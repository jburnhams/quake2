/**
 * The player's HUD and the help that feeds it, ported from the rerelease: G_SetStats (p_hud.cpp),
 * G_PlayerNotifyGoal (g_target.cpp) and G_SetClientSound (p_view.cpp).
 *
 * ps.stats is the rerelease's array of 64 shorts, kept on the client (`client.ps.stats`) from frame
 * to frame as player_state_t keeps it: some stats are set elsewhere (the pickup icon when an item
 * is touched, the selected item's name when it changes) and only cleared here. The ammo and powerup
 * counts are packed into it bit by bit (set_compressed_integer), each at its item's wheel index,
 * the order SetItemNames gives the items.
 *
 * The port's inventory is not the rerelease's array of counts, so `itemCount` reads each item's
 * count out of it. Not ported: the disguise icon, coop and chase stats, the rogue spheres' timers,
 * CTF stats and the N64 goals.
 */
import type { Entity } from '../entities/entity.js';
import { EntityFlags } from '../entities/enums.js';
import type { EntitySystem } from '../entities/system.js';
import { WEAPON_ITEMS } from '../inventory/items.js';
import { PowerupId, type WeaponId } from '../inventory/playerInventory.js';
import { ITEMLIST, ItemId, type ItemDef } from '../items/itemlist.js';

/** player_stat_t (bg_local.h) */
export const STAT_HEALTH_ICON = 0;
export const STAT_HEALTH = 1;
export const STAT_AMMO_ICON = 2;
export const STAT_AMMO = 3;
export const STAT_ARMOR_ICON = 4;
export const STAT_ARMOR = 5;
export const STAT_SELECTED_ICON = 6;
export const STAT_PICKUP_ICON = 7;
export const STAT_PICKUP_STRING = 8;
export const STAT_TIMER_ICON = 9;
export const STAT_TIMER = 10;
export const STAT_HELPICON = 11;
export const STAT_SELECTED_ITEM = 12;
export const STAT_LAYOUTS = 13;
export const STAT_FRAGS = 14;
export const STAT_FLASHES = 15;
export const STAT_SPECTATOR = 17;
export const STAT_WEAPONS_OWNED_1 = 32;
export const STAT_WEAPONS_OWNED_2 = 33;
export const STAT_AMMO_INFO_START = 34;
export const STAT_POWERUP_INFO_START = 41;
export const STAT_KEY_A = 44;
export const STAT_ACTIVE_WHEEL_WEAPON = 47;
export const STAT_HIT_MARKER = 50;
export const STAT_SELECTED_ITEM_NAME = 51;
export const STAT_HEALTH_BARS = 52;
export const STAT_ACTIVE_WEAPON = 53;
export const MAX_STATS = 64;

/** item_flags_t */
const IF_WEAPON = 1 << 0;
const IF_AMMO = 1 << 1;
const IF_KEY = 1 << 4;
const IF_NO_INFINITE_AMMO = 1 << 10;
const IF_POWERUP_WHEEL = 1 << 11;

/** ammo_t and powerup_t counts, and the stats that pack them (bg_local.h) */
const AMMO_MAX = 12;
const POWERUP_MAX = 23;
const NUM_BITS_FOR_AMMO = 9;
const NUM_BITS_PER_POWERUP = 2;
const numOfTypeForBits = (bits: number) => Math.trunc((bits + 15) / 17);
const NUM_AMMO_STATS = numOfTypeForBits(NUM_BITS_FOR_AMMO * AMMO_MAX);
const NUM_POWERUP_STATS = numOfTypeForBits(NUM_BITS_PER_POWERUP * POWERUP_MAX);
const AMMO_VALUE_INFINITE = (1 << NUM_BITS_FOR_AMMO) - 1;

/** layout_flags_t */
const LAYOUTS_LAYOUT = 1;
const LAYOUTS_INVENTORY = 2;
const LAYOUTS_HIDE_HUD = 4;
const LAYOUTS_INTERMISSION = 8;
const LAYOUTS_HELP = 16;
const LAYOUTS_HIDE_CROSSHAIR = 32;

/** CENTER_HANDED */
const CENTER_HANDED = 2;
const MAX_HEALTH_BARS = 2;

const items = ITEMLIST.filter((it): it is ItemDef => !!it);

/** SetItemNames' wheel indexes: ammo, then weapons, then powerups, each in item order. */
const ammoWheel = new Map<number, number>();
const weaponWheel = new Map<number, number>();
const powerupWheel = new Map<number, number>();
for (const it of items) if (it.flags & IF_AMMO) ammoWheel.set(it.id, ammoWheel.size);
for (const it of items) if (it.flags & IF_WEAPON) weaponWheel.set(it.id, weaponWheel.size);
for (const it of items) if (it.flags & IF_POWERUP_WHEEL && !(it.flags & IF_WEAPON)) powerupWheel.set(it.id, powerupWheel.size);

/** InitItems' ammolist and poweruplist: the item for each ammo_t and powerup_t (the last one wins). */
const ammolist: (ItemDef | undefined)[] = [];
const poweruplist: (ItemDef | undefined)[] = [];
for (const it of items) {
  if (it.flags & IF_AMMO && it.tag >= 0 && it.tag < AMMO_MAX) ammolist[it.tag] = it;
  else if (it.flags & IF_POWERUP_WHEEL && !(it.flags & IF_WEAPON) && it.tag >= 0 && it.tag < POWERUP_MAX) poweruplist[it.tag] = it;
}

const byClassname = new Map(items.map((it) => [it.classname, it] as const));
/** The port's names for the rerelease's items (hand grenades and traps are their ammo items). */
const ALIASES: Record<string, string> = { weapon_grenades: 'ammo_grenades', weapon_trap: 'ammo_trap', weapon_tesla: 'ammo_tesla', weapon_beam: 'weapon_plasmabeam' };
let weaponItems: Map<WeaponId, number> | undefined;
/** WeaponId to item, made on first use (WEAPON_ITEMS and this module import each other). */
function weaponItemId(): Map<WeaponId, number> {
  if (weaponItems) return weaponItems;
  weaponItems = new Map();
  for (const w of Object.values(WEAPON_ITEMS)) {
    const it = byClassname.get(ALIASES[w.id] ?? w.id);
    if (it) weaponItems.set(w.weaponId, it.id);
  }
  return weaponItems;
}

/** The rerelease item a weapon is (IT_WEAPON_BLASTER for the blaster), or IT_NULL. */
export function itemOfWeapon(weapon: WeaponId | undefined | null): number {
  return weapon === undefined || weapon === null ? ItemId.IT_NULL : (weaponItemId().get(weapon) ?? ItemId.IT_NULL);
}

const ARMOR_ITEM: Record<string, number> = { body: ItemId.IT_ARMOR_BODY, combat: ItemId.IT_ARMOR_COMBAT, jacket: ItemId.IT_ARMOR_JACKET };

/** The port's running powerups (inventory.powerups) by item. */
export const POWERUP_ITEM: Partial<Record<number, PowerupId>> = {
  [ItemId.IT_ITEM_QUAD]: PowerupId.QuadDamage,
  [ItemId.IT_ITEM_INVULNERABILITY]: PowerupId.Invulnerability,
  [ItemId.IT_ITEM_DOUBLE]: PowerupId.DoubleDamage,
  [ItemId.IT_ITEM_INVISIBILITY]: PowerupId.Invisibility,
  [ItemId.IT_ITEM_ENVIROSUIT]: PowerupId.EnviroSuit,
  [ItemId.IT_ITEM_REBREATHER]: PowerupId.Rebreather,
  [ItemId.IT_ITEM_SILENCER]: PowerupId.Silencer,
};

/** The power armour items, which the port keeps in inventory.items by classname. */
const POWER_ARMOR_ITEMS = new Set<number>([ItemId.IT_ITEM_POWER_SCREEN, ItemId.IT_ITEM_POWER_SHIELD]);

/** The port's name for a key item: it names the coloured keys key_blue..key_yellow, where the game's are key_blue_key. */
function keyName(it: ItemDef): string | undefined {
  return it.classname?.replace(/^(key_(?:blue|red|green|yellow))_key$/, '$1');
}

/** GetItemByAmmo: the item for an ammo_t. */
export function itemOfAmmo(ammo: number): ItemDef | undefined {
  return ammolist[ammo];
}

/** The weapon an item is (a weapon, or ammo that is one, such as grenades), if any. */
export function weaponOfItem(id: number): WeaponId | undefined {
  for (const [w, item] of weaponItemId()) if (item === id) return w;
  return undefined;
}

/** pers.inventory[id], read out of the port's inventory. */
export function itemCount(ent: Entity, id: number): number {
  const client = ent.client!;
  const inv = client.inventory;
  const it = ITEMLIST[id];
  if (!it) return 0;
  if (it.flags & IF_AMMO && it.tag >= 0 && it.tag < AMMO_MAX && ammolist[it.tag] === it) return inv.ammo.counts[it.tag] ?? 0;
  // weapons, keys and power armour are had in the port's sets; how many in `held`
  const many = () => Math.max(1, inv.held?.get(id) ?? 1);
  if (it.flags & IF_WEAPON) {
    for (const [w, item] of weaponItemId()) if (item === id && inv.ownedWeapons.has(w)) return many();
    return 0;
  }
  if (id === ItemId.IT_ARMOR_BODY || id === ItemId.IT_ARMOR_COMBAT || id === ItemId.IT_ARMOR_JACKET) {
    return inv.armor && inv.armor.armorType && ARMOR_ITEM[inv.armor.armorType] === id ? inv.armor.armorCount : 0;
  }
  if (it.flags & IF_KEY) {
    const key = keyName(it);
    return key && inv.keys.has(key as never) ? many() : 0;
  }
  if (POWER_ARMOR_ITEMS.has(id)) return it.classname && inv.items.has(it.classname) ? many() : 0;
  // everything else (powerups held but not used, adrenaline, the compass) is counted in `held`
  return inv.held?.get(id) ?? (it.classname && inv.items.has(it.classname) ? 1 : 0);
}

/**
 * pers.inventory[id] = count, written into the port's inventory. Weapons, keys and power armour are
 * had or not in the port's sets, with any count above one kept in `held` (give all's eight keys, a
 * second weapon); armour is one kind at a time.
 */
export function setItemCount(ent: Entity, id: number, count: number): void {
  const inv = ent.client!.inventory;
  const it = ITEMLIST[id];
  if (!it) return;
  const held = ((inv as { held?: Map<number, number> }).held ??= new Map());
  const counted = () => {
    if (count > 1) held.set(id, count);
    else held.delete(id);
  };
  if (it.flags & IF_AMMO && it.tag >= 0 && it.tag < AMMO_MAX && ammolist[it.tag] === it) {
    inv.ammo.counts[it.tag] = count;
    return;
  }
  if (it.flags & IF_WEAPON) {
    const w = weaponOfItem(id);
    if (w === undefined) return;
    if (count > 0) inv.ownedWeapons.add(w);
    else inv.ownedWeapons.delete(w);
    counted();
    return;
  }
  const armor = Object.entries(ARMOR_ITEM).find(([, item]) => item === id)?.[0];
  if (armor) {
    if (count > 0) inv.armor = { armorType: armor as never, armorCount: count };
    else if (inv.armor?.armorType === armor) inv.armor = null;
    return;
  }
  if (it.flags & IF_KEY) {
    const key = keyName(it);
    if (!key) return;
    if (count > 0) inv.keys.add(key as never);
    else inv.keys.delete(key as never);
    counted();
    return;
  }
  if (POWER_ARMOR_ITEMS.has(id)) {
    if (!it.classname) return;
    if (count > 0) inv.items.add(it.classname);
    else inv.items.delete(it.classname);
    counted();
    return;
  }
  if (it.classname) inv.items.delete(it.classname);
  if (count > 0) held.set(id, count);
  else held.set(id, 0);
}

/** The stats as little-endian bytes: set_compressed_integer writes a short at any byte. */
function setCompressedInteger(stats: number[], start: number, bitsPerValue: number, id: number, count: number): void {
  const bitOffset = bitsPerValue * id;
  const byte = start * 2 + (bitOffset >> 3);
  const shift = bitOffset & 7;
  const mask = (((1 << bitsPerValue) - 1) << shift) & 0xffff;
  const read = (b: number) => (stats[b >> 1]! >> ((b & 1) * 8)) & 0xff;
  const write = (b: number, v: number) => {
    const i = b >> 1;
    const s = (b & 1) * 8;
    const u = ((stats[i]! & 0xffff) & ~(0xff << s)) | ((v & 0xff) << s);
    stats[i] = (u << 16) >> 16;
  };
  const base = read(byte) | (read(byte + 1) << 8);
  const value = (base & ~mask) | ((count << shift) & mask);
  write(byte, value & 0xff);
  write(byte + 1, value >> 8);
}

/** client.ps.stats, made on first use. */
export function playerStats(ent: Entity): number[] {
  const ps = (ent.client!.ps ??= {} as never) as { stats?: number[] };
  return (ps.stats ??= new Array(MAX_STATS).fill(0));
}

/** The rerelease's level.time in whole ms, to compare as gtime_t does. */
const ms = (seconds: number) => Math.round(seconds * 1000);

/** powerup_table (p_hud.cpp): the timers the HUD can show, in the table's order. */
const POWERUP_TIMERS: { item: number; time: 'quad_time' | 'double_time' | 'invincible_time' | 'invisible_time' | 'enviro_time' | 'breather_time' | 'quadfire_time' | 'ir_time' | null; count: 'silencer_shots' | null }[] = [
  { item: ItemId.IT_ITEM_QUAD, time: 'quad_time', count: null },
  { item: ItemId.IT_ITEM_QUADFIRE, time: 'quadfire_time', count: null },
  { item: ItemId.IT_ITEM_DOUBLE, time: 'double_time', count: null },
  { item: ItemId.IT_ITEM_INVULNERABILITY, time: 'invincible_time', count: null },
  { item: ItemId.IT_ITEM_INVISIBILITY, time: 'invisible_time', count: null },
  { item: ItemId.IT_ITEM_ENVIROSUIT, time: 'enviro_time', count: null },
  { item: ItemId.IT_ITEM_REBREATHER, time: 'breather_time', count: null },
  { item: ItemId.IT_ITEM_IR_GOGGLES, time: 'ir_time', count: null },
  { item: ItemId.IT_ITEM_SILENCER, time: null, count: 'silencer_shots' },
];

/** G_SetStats */
export function G_SetStats(ent: Entity, sys: EntitySystem): void {
  const client = ent.client!;
  const stats = playerStats(ent);
  const level = sys.level as { intermissiontime?: number; story_active?: boolean } | undefined;
  const now = sys.timeSeconds;
  const pers = client.pers ?? ({} as NonNullable<typeof client.pers>);

  // health
  stats[STAT_HEALTH_ICON] = sys.imageIndex('i_health');
  stats[STAT_HEALTH] = ent.health;

  // weapons
  let weaponbits = 0;
  for (let id = ItemId.IT_WEAPON_GRAPPLE; id <= ItemId.IT_WEAPON_DISRUPTOR; id++) {
    if (itemCount(ent, id)) weaponbits |= 1 << weaponWheel.get(id)!;
  }
  stats[STAT_WEAPONS_OWNED_1] = (((weaponbits & 0xffff) << 16) >> 16);
  stats[STAT_WEAPONS_OWNED_2] = (((weaponbits >>> 16) << 16) >> 16);

  const weapon = itemOfWeapon(client.inventory.currentWeapon);
  const newweapon = itemOfWeapon(client.newWeapon);
  stats[STAT_ACTIVE_WHEEL_WEAPON] = newweapon ? weaponWheel.get(newweapon)! : weapon ? weaponWheel.get(weapon)! : -1;
  stats[STAT_ACTIVE_WEAPON] = weapon ? weaponWheel.get(weapon)! : -1;

  // ammo
  stats[STAT_AMMO_ICON] = 0;
  stats[STAT_AMMO] = 0;
  const weaponDef = weapon ? ITEMLIST[weapon] : null;
  if (weaponDef?.ammo) {
    const ammo = ITEMLIST[weaponDef.ammo]!;
    if (!checkInfiniteAmmo(ammo, sys)) {
      stats[STAT_AMMO_ICON] = sys.imageIndex(ammo.icon!);
      stats[STAT_AMMO] = itemCount(ent, ammo.id);
    }
  }

  for (let i = 0; i < NUM_AMMO_STATS; i++) stats[STAT_AMMO_INFO_START + i] = 0;
  for (let a = 0; a < AMMO_MAX; a++) {
    const ammo = ammolist[a]!;
    const val = checkInfiniteAmmo(ammo, sys) ? AMMO_VALUE_INFINITE : Math.min(Math.max(itemCount(ent, ammo.id), 0), AMMO_VALUE_INFINITE - 1);
    setCompressedInteger(stats, STAT_AMMO_INFO_START, NUM_BITS_FOR_AMMO, ammoWheel.get(ammo.id)!, val);
  }

  // armor: a power armour that is on flashes with the other armour (PowerArmorType: shield before screen)
  const armor = client.inventory.armor;
  const armorIndex = armor && armor.armorType && armor.armorCount > 0 ? ARMOR_ITEM[armor.armorType]! : 0;
  const powerType = !(ent.flags & EntityFlags.PowerArmor)
    ? 0
    : itemCount(ent, ItemId.IT_ITEM_POWER_SHIELD) > 0
      ? ItemId.IT_ITEM_POWER_SHIELD
      : itemCount(ent, ItemId.IT_ITEM_POWER_SCREEN) > 0
        ? ItemId.IT_ITEM_POWER_SCREEN
        : 0;
  if (powerType && (!armorIndex || ms(now) % 3000 < 1500)) {
    stats[STAT_ARMOR_ICON] = sys.imageIndex(powerType === ItemId.IT_ITEM_POWER_SHIELD ? 'i_powershield' : 'i_powerscreen');
    stats[STAT_ARMOR] = itemCount(ent, ItemId.IT_AMMO_CELLS);
  } else if (armorIndex) {
    stats[STAT_ARMOR_ICON] = sys.imageIndex(ITEMLIST[armorIndex]!.icon!);
    stats[STAT_ARMOR] = itemCount(ent, armorIndex);
  } else {
    stats[STAT_ARMOR_ICON] = 0;
    stats[STAT_ARMOR] = 0;
  }

  // pickup message
  if (ms(now) > ms(client.pickup_msg_time ?? 0)) {
    stats[STAT_PICKUP_ICON] = 0;
    stats[STAT_PICKUP_STRING] = 0;
  }

  // owned powerups
  for (let i = 0; i < NUM_POWERUP_STATS; i++) stats[STAT_POWERUP_INFO_START + i] = 0;
  for (let p = 0; p < POWERUP_MAX; p++) {
    const powerup = poweruplist[p];
    if (!powerup) continue;
    let val: number;
    if (powerup.id === ItemId.IT_ITEM_POWER_SCREEN || powerup.id === ItemId.IT_ITEM_POWER_SHIELD) {
      // 2 while the armour is switched on
      val = !itemCount(ent, powerup.id) ? 0 : ent.flags & EntityFlags.PowerArmor ? 2 : 1;
    } else if (powerup.id === ItemId.IT_ITEM_FLASHLIGHT) {
      val = !itemCount(ent, powerup.id) ? 0 : ent.flags & EntityFlags.Flashlight ? 2 : 1;
    } else {
      val = Math.min(Math.max(itemCount(ent, powerup.id), 0), 3);
    }
    setCompressedInteger(stats, STAT_POWERUP_INFO_START, NUM_BITS_PER_POWERUP, powerupWheel.get(powerup.id)!, val);
  }

  // timers
  stats[STAT_TIMER_ICON] = 0;
  stats[STAT_TIMER] = 0;
  let best: (typeof POWERUP_TIMERS)[number] | null = null;
  const timeOf = (p: (typeof POWERUP_TIMERS)[number]) => (p.time ? ((client as unknown as Record<string, unknown>)[p.time] as number | undefined) ?? 0 : 0);
  for (const p of POWERUP_TIMERS) {
    const countValue = p.count ? ((client as unknown as Record<string, unknown>)[p.count] as number | undefined) ?? 0 : 0;
    if (p.time && ms(timeOf(p)) <= ms(now)) continue;
    else if (p.count && !countValue) continue;
    if (!best) {
      best = p;
      continue;
    }
    if (p.time && best.time && ms(timeOf(p)) < ms(timeOf(best))) best = p;
    else if (p.count && !best.time) best = p;
  }
  if (best) {
    const value = best.count
      ? (((client as unknown as Record<string, unknown>)[best.count] as number | undefined) ?? 0)
      : Math.ceil((ms(timeOf(best)) - ms(now)) / 1000);
    stats[STAT_TIMER_ICON] = sys.imageIndex(ITEMLIST[best.item]!.icon!);
    stats[STAT_TIMER] = value;
  }

  // selected item
  const selected = pers.selected_item ?? 0;
  stats[STAT_SELECTED_ITEM] = selected;
  if (!selected) stats[STAT_SELECTED_ICON] = 0;
  else {
    stats[STAT_SELECTED_ICON] = sys.imageIndex(ITEMLIST[selected]!.icon!);
    if (ms(pers.selected_item_time ?? 0) < ms(now)) stats[STAT_SELECTED_ITEM_NAME] = 0;
  }

  // layouts
  stats[STAT_LAYOUTS] = 0;
  const c = client as { showscores?: boolean; showhelp?: boolean; showinventory?: boolean; showeou?: boolean };
  if (sys.deathmatch) {
    if ((pers.health ?? ent.health) <= 0 || level?.intermissiontime || c.showscores) stats[STAT_LAYOUTS] |= LAYOUTS_LAYOUT;
    if (c.showinventory && (pers.health ?? ent.health) > 0) stats[STAT_LAYOUTS] |= LAYOUTS_INVENTORY;
  } else {
    if (c.showscores || c.showhelp || c.showeou) stats[STAT_LAYOUTS] |= LAYOUTS_LAYOUT;
    if (c.showinventory && (pers.health ?? ent.health) > 0) stats[STAT_LAYOUTS] |= LAYOUTS_INVENTORY;
    if (c.showhelp) stats[STAT_LAYOUTS] |= LAYOUTS_HELP;
  }
  if (level?.intermissiontime) {
    if (sys.deathmatch) stats[STAT_LAYOUTS] |= LAYOUTS_HIDE_HUD | LAYOUTS_INTERMISSION;
  }
  if (level?.story_active) stats[STAT_LAYOUTS] |= LAYOUTS_HIDE_CROSSHAIR;
  else stats[STAT_LAYOUTS] &= ~LAYOUTS_HIDE_CROSSHAIR;

  // [Paril-KEX] key display
  if (!sys.deathmatch) {
    stats[STAT_KEY_A] = stats[STAT_KEY_A + 1] = stats[STAT_KEY_A + 2] = 0;
    const held = items.filter((it) => it.flags & IF_KEY && itemCount(ent, it.id)).map((it) => it.id);
    const offset = held.length > 3 ? Math.trunc(ms(now) / 1000 / 5) : 0;
    for (let i = 0; i < Math.min(held.length, 3); i++) stats[STAT_KEY_A + i] = sys.imageIndex(ITEMLIST[held[(i + offset) % held.length]!]!.icon!);
  }

  // frags
  stats[STAT_FRAGS] = client.score ?? 0;

  // help icon / current weapon if not shown
  const helpchanged = pers.helpchanged ?? 0;
  if (helpchanged >= 1 && helpchanged <= 2 && ms(now) % 1000 < 500) stats[STAT_HELPICON] = sys.imageIndex('i_help');
  else if ((pers as { hand?: number }).hand === CENTER_HANDED && weaponDef) stats[STAT_HELPICON] = sys.imageIndex(weaponDef.icon!);
  else stats[STAT_HELPICON] = 0;

  stats[STAT_SPECTATOR] = 0;

  for (let i = 0; i < MAX_HEALTH_BARS; i++) setCompressedInteger(stats, STAT_HEALTH_BARS, 8, i, healthBarByte(ent, i, sys));
}

const HEALTH_BAR_ON = 0x80;
const SPAWNFLAG_HEALTHBAR_PVS_ONLY = 1;

/** G_SetStats' health bars: bit 7 shows the bar, the rest is the share of health left in 127ths. */
function healthBarByte(ent: Entity, i: number, sys: EntitySystem): number {
  const bars = sys.level?.health_bar_entities;
  const bar = bars?.[i];
  if (!bar) return 0;
  // a killtarget freed the target_healthbar itself: id would read through its cleared enemy
  if (!bar.inUse || (!bar.timestamp && !bar.enemy)) {
    bars![i] = null;
    return 0;
  }
  if (bar.timestamp) {
    if (bar.timestamp < sys.timeSeconds) {
      bars![i] = null;
      return 0;
    }
    return HEALTH_BAR_ON;
  }
  const monster = bar.enemy!;
  if (!monster.inUse || monster.health <= 0) {
    // hack for Makron
    if (monster.monsterinfo.double_trouble) return HEALTH_BAR_ON;
    if (bar.delay) {
      bar.timestamp = sys.timeSeconds + bar.delay;
      return HEALTH_BAR_ON;
    }
    bars![i] = null;
    return 0;
  }
  if (bar.spawnflags & SPAWNFLAG_HEALTHBAR_PVS_ONLY && !sys.inPVS(ent.origin, monster.origin)) return 0;
  return Math.trunc(Math.fround(Math.fround(monster.health / monster.max_health) * 127)) | HEALTH_BAR_ON;
}

/** G_CheckInfiniteAmmo: only with g_infinite_ammo, which the port does not have. */
function checkInfiniteAmmo(item: ItemDef, _sys: EntitySystem): boolean {
  if (item.flags & IF_NO_INFINITE_AMMO) return false;
  return false;
}

/** G_PlayerNotifyGoal: a new mission objective starts the help icon blinking. */
export function G_PlayerNotifyGoal(ent: Entity, sys: EntitySystem): void {
  if (sys.deathmatch) return; // no goals in DM
  const client = ent.client!;
  if (ms(sys.timeSeconds) - ms(client.entertime ?? 0) < 300) return;
  const level = sys.level as { help1changed?: number; help2changed?: number };
  const pers = client.pers;
  if (!pers) return;
  const h1 = level.help1changed ?? 0;
  const h2 = level.help2changed ?? 0;
  if ((pers.game_help1changed ?? 0) !== h1) {
    pers.game_help1changed = h1;
    pers.helpchanged = 1;
    pers.help_time = (ms(sys.timeSeconds) + 5000) / 1000;
  }
  if ((pers.game_help2changed ?? 0) !== h2) {
    pers.game_help2changed = h2;
    pers.helpchanged = 1;
    pers.help_time = (ms(sys.timeSeconds) + 5000) / 1000;
  }
}

/** G_SetClientSound */
export function G_SetClientSound(ent: Entity, sys: EntitySystem): void {
  const client = ent.client!;
  const pers = client.pers;
  // help beep (no more than three times)
  if (pers && pers.helpchanged && pers.helpchanged <= 3 && ms(pers.help_time ?? 0) < ms(sys.timeSeconds)) {
    if (pers.helpchanged === 1) sys.sound(ent, 0, 'misc/pc_up.wav', 1, 3, 0); // [KEX] haleyjd: once only (CHAN_AUTO, ATTN_STATIC)
    pers.helpchanged++;
    pers.help_time = (ms(sys.timeSeconds) + 5000) / 1000;
  }

  // reset defaults
  ent.sound = 0;
  if (ent.waterlevel && ent.watertype & (8 | 16)) {
    // CONTENTS_LAVA | CONTENTS_SLIME
    ent.sound = sys.soundIndex('player/fry.wav');
    return;
  }
  if (ent.deadflag || pers?.spectator) return;

  if (client.weapon_sound) ent.sound = client.weapon_sound;
  else {
    const weapon = itemOfWeapon(client.inventory.currentWeapon);
    if (weapon === ItemId.IT_WEAPON_RAILGUN) ent.sound = sys.soundIndex('weapons/rg_hum.wav');
    else if (weapon === ItemId.IT_WEAPON_BFG) ent.sound = sys.soundIndex('weapons/bfg_hum.wav');
    else if (weapon === ItemId.IT_WEAPON_PHALANX) ent.sound = sys.soundIndex('weapons/phaloop.wav');
  }
}

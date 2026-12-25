/**
 * ClientCommand and the commands it runs, ported from the rerelease g_cmds.cpp, with the item
 * uses and drops they call (g_items.cpp, p_weapon.cpp's Use_Weapon, rogue's Use_IR and Use_Double).
 *
 * A command is the console line a client sends (`use shotgun`, `give all`, `invnext`), split into
 * words: args[0] is the command (gi.argv(0)) and the rest joined by spaces is gi.args().
 *
 * Not ported: the say, score, help, chase-camera, CTF and team commands, the menu, spawn,
 * teleport, the POI and AI debugging commands. A command the game does not know is a chat line
 * in the rerelease (Cmd_Say_f), which has no effect on the game here.
 *
 * The inventory is still the port's (client.inventory), read and written through itemCount and
 * setItemCount as pers.inventory would be. The powerups' times are client fields (quad_time and so
 * on, in seconds) as the game's damage code reads them, and inventory.powerups as the port's view
 * and weapon code reads them.
 */
import { ATTN_NORM, CONTENTS_SOLID, PowerupId, RenderFx, SoundChannel, ZERO_VEC3, type Vec3 } from '@quake2ts/shared';
import { G_FixStuckObject } from '../ai/monsterStart.js';
import { DamageMod } from '../combat/damageMods.js';
import { MoveType, ServerFlags, Solid, type Entity } from '../entities/entity.js';
import { EntityFlags } from '../entities/enums.js';
import { ItemFlag, spawnItem } from '../entities/items/spawnItem.js';
import {
  Add_Ammo, IF_ANY, SelectNextItem, SelectPrevItem, SPAWNFLAG_ITEM_DROPPED, SPAWNFLAG_ITEM_DROPPED_PLAYER, Touch_Item, touchItem, ValidateSelectedItem,
} from '../entities/items/touch.js';
import type { EntitySystem } from '../entities/system.js';
import { ITEMLIST, ItemId, type ItemDef } from '../items/itemlist.js';
import { itemCount, itemOfWeapon, setItemCount, weaponOfItem } from './hud.js';
import { toggleScoreboard } from './scoreboard.js';
import { angleVectorsF } from './view.js';
import { saveables, bound } from '../save/saveable.js';

const RF_NO_LOD = 1 << 25;

/** pers.autoshield: AUTO_SHIELD_MANUAL, as no userinfo here sets one. */
const AUTO_SHIELD_MANUAL = -1;
const autoshield: number = AUTO_SHIELD_MANUAL;

/** g_select_empty */
const G_SELECT_EMPTY = 0;

/** A client's line as the game reads it: gi.argv(i), gi.argc() and gi.args(). */
interface Args {
  argv(i: number): string;
  readonly argc: number;
  readonly args: string;
}

function makeArgs(words: readonly string[]): Args {
  return {
    argv: (i) => words[i] ?? '',
    argc: words.length,
    args: words.slice(1).join(' '),
  };
}

const eq = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** atoi: the leading integer, or 0. */
const atoi = (s: string) => {
  const n = parseInt(s, 10);
  return Number.isFinite(n) ? n : 0;
};

/** gi.LocClient_Print: the port's engine has a centre print only, so prints are not shown. */
function clientPrint(_ent: Entity, _message: string): void {}

/** FindItem: by use_name, ignoring case. */
export function FindItem(name: string): ItemDef | null {
  for (const it of ITEMLIST) if (it?.use_name && eq(it.use_name, name)) return it;
  return null;
}

/** FindItemByClassname */
function FindItemByClassname(name: string): ItemDef | null {
  for (const it of ITEMLIST) if (it?.classname && eq(it.classname, name)) return it;
  return null;
}

/** InitItems' weapon chains: each chained item's chain_next, the chain's root first. */
let chainNext: Map<number, number> | undefined;
function chain_next(id: number): number {
  if (!chainNext) {
    chainNext = new Map();
    for (let i = ItemId.IT_NULL; i < ItemId.IT_TOTAL; i++) {
      const item: ItemDef | null | undefined = ITEMLIST[i];
      if (!item?.chain) continue;
      if (chainNext.has(i)) continue; // already initialized
      const root: number = item.chain;
      if (!chainNext.has(root)) chainNext.set(root, root);
      // if we're not the first in chain, add us now
      if (root !== i) {
        // end of chain is one whose chain_next points to the root
        let c = root;
        while (chainNext.get(c) !== root) c = chainNext.get(c)!;
        // splice us in
        chainNext.set(i, root);
        chainNext.set(c, i);
      }
    }
  }
  return chainNext.get(id) ?? ItemId.IT_NULL;
}

/** pers.weapon, newweapon and lastweapon as item ids. */
const persWeapon = (ent: Entity) => itemOfWeapon(ent.client!.inventory.currentWeapon);
const newWeapon = (ent: Entity) => itemOfWeapon(ent.client!.newWeapon);
const lastWeapon = (ent: Entity) => itemOfWeapon((ent.client!.pers as { lastweapon?: never } | undefined)?.lastweapon);

/** Weapon_IsPartOfChain */
const isPartOfChain = (item: ItemDef, other: number) => !!other && !!ITEMLIST[other]?.chain && !!item.chain && ITEMLIST[other]!.chain === item.chain;

const enum WeapSwitch {
  AlreadyUsing,
  NoWeapon,
  NoAmmo,
  NotEnoughAmmo,
  Valid,
}

/** Weapon_AttemptSwitch */
function Weapon_AttemptSwitch(ent: Entity, item: ItemDef, silent: boolean): WeapSwitch {
  if (persWeapon(ent) === item.id) return WeapSwitch.AlreadyUsing;
  if (!itemCount(ent, item.id)) return WeapSwitch.NoWeapon;
  if (item.ammo && !G_SELECT_EMPTY && !(item.flags & ItemFlag.Ammo)) {
    if (!itemCount(ent, item.ammo)) {
      if (!silent) clientPrint(ent, '$g_no_ammo');
      return WeapSwitch.NoAmmo;
    }
    if (itemCount(ent, item.ammo) < item.quantity) {
      if (!silent) clientPrint(ent, '$g_not_enough_ammo');
      return WeapSwitch.NotEnoughAmmo;
    }
  }
  return WeapSwitch.Valid;
}

/** Use_Weapon: make the weapon ready if there is ammo. */
function Use_Weapon(ent: Entity, item: ItemDef): void {
  const client = ent.client!;
  const chains = !(client as { no_weapon_chains?: boolean }).no_weapon_chains;
  let wanted: number;
  let root: number;
  if (chains && isPartOfChain(item, newWeapon(ent))) {
    // if we're switching to a weapon in this chain already, start from the weapon after it
    root = newWeapon(ent);
    wanted = chain_next(root);
  } else if (chains && isPartOfChain(item, persWeapon(ent))) {
    // if we're already holding a weapon in this chain, start from the weapon after that one
    root = persWeapon(ent);
    wanted = chain_next(root);
  } else {
    // start from beginning of chain (if any)
    wanted = root = item.id;
  }

  let result = WeapSwitch.NoWeapon;
  for (;;) {
    // try the weapon currently in the chain
    if ((result = Weapon_AttemptSwitch(ent, ITEMLIST[wanted]!, false)) === WeapSwitch.Valid) break;
    // no chains
    if (!chain_next(wanted) || !chains) break;
    wanted = chain_next(wanted);
    // we wrapped back to the root item
    if (wanted === root) break;
  }

  if (result === WeapSwitch.Valid) {
    client.newWeapon = weaponOfItem(wanted); // change to this weapon when down
  } else if (Weapon_AttemptSwitch(ent, ITEMLIST[wanted]!, true) === WeapSwitch.NoWeapon && wanted !== persWeapon(ent) && wanted !== newWeapon(ent)) {
    clientPrint(ent, '$g_out_of_item');
  }
}

type ClientTimes = {
  quad_time?: number; quadfire_time?: number; breather_time?: number; enviro_time?: number; invincible_time?: number;
  invisible_time?: number; ir_time?: number; double_time?: number; silencer_shots?: number;
};

/**
 * One of the timed powerups: one fewer carried, its time on (max(level.time, time) + seconds), and
 * the port's own record of it in inventory.powerups (milliseconds).
 */
function usePowerup(ent: Entity, item: ItemDef, field: keyof ClientTimes, powerup: PowerupId, seconds: number, sys: EntitySystem): void {
  const client = ent.client! as typeof ent.client & ClientTimes;
  setItemCount(ent, item.id, itemCount(ent, item.id) - 1);
  const until = Math.max(sys.timeSeconds, client[field] ?? 0) + seconds;
  client[field] = until;
  client.inventory.powerups.set(powerup, Math.round(until * 1000));
}

const itemSound = (ent: Entity, sound: string, sys: EntitySystem) => sys.sound(ent, SoundChannel.Item, sound, 1, ATTN_NORM, 0);

const USES: Record<string, (ent: Entity, item: ItemDef, sys: EntitySystem) => void> = {
  Use_Weapon: (ent, item) => Use_Weapon(ent, item),
  Use_Quad(ent, item, sys) {
    usePowerup(ent, item, 'quad_time', PowerupId.QuadDamage, 30, sys);
    itemSound(ent, 'items/damage.wav', sys);
  },
  Use_QuadFire(ent, item, sys) {
    usePowerup(ent, item, 'quadfire_time', PowerupId.QuadFire, 30, sys);
    itemSound(ent, 'items/quadfire1.wav', sys);
  },
  Use_Breather: (ent, item, sys) => usePowerup(ent, item, 'breather_time', PowerupId.Rebreather, 30, sys),
  Use_Envirosuit: (ent, item, sys) => usePowerup(ent, item, 'enviro_time', PowerupId.EnviroSuit, 30, sys),
  Use_Invulnerability(ent, item, sys) {
    usePowerup(ent, item, 'invincible_time', PowerupId.Invulnerability, 30, sys);
    itemSound(ent, 'items/protect.wav', sys);
  },
  Use_Invisibility(ent, item, sys) {
    usePowerup(ent, item, 'invisible_time', PowerupId.Invisibility, 30, sys);
    itemSound(ent, 'items/protect.wav', sys);
  },
  Use_IR(ent, item, sys) {
    usePowerup(ent, item, 'ir_time', PowerupId.IRGoggles, 60, sys);
    itemSound(ent, 'misc/ir_start.wav', sys);
  },
  Use_Double(ent, item, sys) {
    usePowerup(ent, item, 'double_time', PowerupId.DoubleDamage, 30, sys);
    itemSound(ent, 'misc/ddamage1.wav', sys);
  },
  Use_Silencer(ent, item) {
    setItemCount(ent, item.id, itemCount(ent, item.id) - 1);
    const client = ent.client! as typeof ent.client & ClientTimes;
    client.silencer_shots = (client.silencer_shots ?? 0) + 30;
  },
  Use_Adrenaline(ent, item, sys) {
    if (!sys.deathmatch) ent.max_health += 1;
    if (ent.health < ent.max_health) ent.health = ent.max_health;
    itemSound(ent, 'items/n_health.wav', sys);
    setItemCount(ent, item.id, itemCount(ent, item.id) - 1);
  },
  Use_PowerArmor: (ent, _item, sys) => Use_PowerArmor(ent, sys),
};

/** Use_PowerArmor: turn it off, or on if there are cells. */
function Use_PowerArmor(ent: Entity, sys: EntitySystem): void {
  if (ent.flags & EntityFlags.PowerArmor) {
    ent.flags &= ~(EntityFlags.PowerArmor | EntityFlags.WantsPowerArmor);
    sys.sound(ent, SoundChannel.Auto, 'misc/power2.wav', 1, ATTN_NORM, 0);
    return;
  }
  if (!itemCount(ent, ItemId.IT_AMMO_CELLS)) {
    clientPrint(ent, '$g_no_cells_power_armor');
    return;
  }
  ent.flags |= EntityFlags.PowerArmor;
  // (pers.autoshield is AUTO_SHIELD_MANUAL, so not FL_WANTS_POWER_ARMOR)
  sys.sound(ent, SoundChannel.Auto, 'misc/power1.wav', 1, ATTN_NORM, 0);
}

/** G_CheckPowerArmor: with a manual shield, only turned off when the cells run out. */
export function G_CheckPowerArmor(ent: Entity, sys: EntitySystem): void {
  const hasEnoughCells = !!itemCount(ent, ItemId.IT_AMMO_CELLS);
  if (ent.flags & EntityFlags.PowerArmor) {
    if (!hasEnoughCells) {
      // ran out of cells for power armor
      ent.flags &= ~EntityFlags.PowerArmor;
      sys.sound(ent, SoundChannel.Auto, 'misc/power2.wav', 1, ATTN_NORM, 0);
    }
  } else if (autoshield !== AUTO_SHIELD_MANUAL && hasEnoughCells && (itemCount(ent, ItemId.IT_ITEM_POWER_SCREEN) || itemCount(ent, ItemId.IT_ITEM_POWER_SHIELD))) {
    ent.flags |= EntityFlags.PowerArmor;
    sys.sound(ent, SoundChannel.Auto, 'misc/power1.wav', 1, ATTN_NORM, 0);
  }
}

/** G_ProjectSource: point + forward * d[0] + right * d[1] + up d[2]. */
function projectSource(point: Vec3, d: Vec3, forward: Vec3, right: Vec3): Vec3 {
  const f = Math.fround;
  return {
    x: f(f(point.x + f(forward.x * d.x)) + f(right.x * d.y)),
    y: f(f(point.y + f(forward.y * d.x)) + f(right.y * d.y)),
    z: f(f(f(point.z + f(forward.z * d.x)) + f(right.z * d.y)) + d.z),
  };
}

/** Drop_Item: the item thrown out in front of the player, touchable after a second. */
export function Drop_Item(ent: Entity, item: ItemDef, sys: EntitySystem): Entity {
  const dropped = sys.spawn();
  dropped.gitem = item;
  dropped.item = item.classname ?? undefined;
  dropped.spawnflags = SPAWNFLAG_ITEM_DROPPED;
  dropped.classname = item.classname ?? '';
  dropped.effects = item.world_model_flags;
  if (item.world_model) sys.setModel(dropped, item.world_model);
  dropped.renderfx = RenderFx.Glow | RF_NO_LOD | RenderFx.IrVisible;
  dropped.mins = { x: -15, y: -15, z: -15 };
  dropped.maxs = { x: 15, y: 15, z: 15 };
  dropped.solid = Solid.Trigger;
  dropped.movetype = MoveType.Toss;
  // drop_temp_touch: not by the one who dropped it
  dropped.touch = Drop_Item_touch(sys);
  dropped.owner = ent;

  let forward: Vec3;
  if (ent.client) {
    const v = angleVectorsF(ent.client.v_angle ?? ent.angles);
    forward = v.forward;
    dropped.origin = projectSource(ent.origin, { x: 24, y: 0, z: -16 }, v.forward, v.right);
    const trace = sys.trace(ent.origin, dropped.mins, dropped.maxs, dropped.origin, ent, CONTENTS_SOLID);
    dropped.origin = { ...trace.endpos };
  } else {
    forward = angleVectorsF(ent.angles).forward;
    dropped.origin = {
      x: (ent.absmin.x + ent.absmax.x) / 2,
      y: (ent.absmin.y + ent.absmax.y) / 2,
      z: (ent.absmin.z + ent.absmax.z) / 2,
    };
  }

  G_FixStuckObject(dropped, dropped.origin, sys);

  dropped.velocity = { x: forward.x * 100, y: forward.y * 100, z: 300 };

  // drop_make_touchable
  dropped.think = Drop_Item_think(sys);
  dropped.nextthink = sys.timeSeconds + 1;
  sys.scheduleThink(dropped, dropped.nextthink);

  sys.linkentity(dropped);
  return dropped;
}

/**
 * TossClientWeapon: in deathmatch the dead drop the weapon they held, if it has ammunition left and
 * can be dropped (not the blaster), and a quad with time to run.
 */
export function TossClientWeapon(ent: Entity, sys: EntitySystem): void {
  const client = ent.client;
  if (!sys.deathmatch || !client) return;
  const held = itemOfWeapon(client.inventory.currentWeapon);
  let item = ITEMLIST.find((i) => i?.id === held);
  if (item && (!itemCount(ent, item.ammo) || !item.drop)) item = undefined;
  const quad = (client.quad_time ?? 0) > sys.timeSeconds + 1;
  const quadfire = (client.quadfire_time ?? 0) > sys.timeSeconds + 1;
  const spread = item && quad ? 22.5 : item && quadfire ? 12.5 : 0;
  // each is thrown a little to one side of the view
  const throwAt = (what: ItemDef, turn: number): Entity => {
    const view = client.v_angle ?? ent.angles;
    client.v_angle = { ...view, y: view.y + turn };
    const dropped = Drop_Item(ent, what, sys);
    client.v_angle = view;
    dropped.spawnflags = (dropped.spawnflags | SPAWNFLAG_ITEM_DROPPED_PLAYER) & ~SPAWNFLAG_ITEM_DROPPED;
    dropped.svflags &= ~ServerFlags.Instanced;
    return dropped;
  };
  if (item) throwAt(item, -spread);
  for (const [active, id, until] of [[quad, ItemId.IT_ITEM_QUAD, client.quad_time], [quadfire, ItemId.IT_ITEM_QUADFIRE, client.quadfire_time]] as const) {
    const what = ITEMLIST.find((i) => i?.id === id);
    if (!active || !what) continue;
    const dropped = throwAt(what, spread);
    dropped.touch = touchItem(sys);
    dropped.think = freeThink(sys);
    dropped.nextthink = until!;
    sys.scheduleThink(dropped, dropped.nextthink);
  }
}

/** Drop_General */
function Drop_General(ent: Entity, item: ItemDef, sys: EntitySystem): void {
  const dropped = Drop_Item(ent, item, sys);
  dropped.spawnflags |= SPAWNFLAG_ITEM_DROPPED_PLAYER;
  dropped.svflags &= ~ServerFlags.Instanced;
  setItemCount(ent, item.id, itemCount(ent, item.id) - 1);
}

const DROPS: Record<string, (ent: Entity, item: ItemDef, sys: EntitySystem) => void> = {
  Drop_General,
  /** Drop_Ammo */
  Drop_Ammo(ent, item, sys) {
    const index = item.id;
    const dropped = Drop_Item(ent, item, sys);
    dropped.spawnflags |= SPAWNFLAG_ITEM_DROPPED_PLAYER;
    dropped.svflags &= ~ServerFlags.Instanced;
    const have = itemCount(ent, index);
    dropped.count = have >= item.quantity ? item.quantity : have;
    if (persWeapon(ent) === item.id && item.flags & ItemFlag.Ammo && have - dropped.count <= 0) {
      clientPrint(ent, '$g_cant_drop_weapon');
      sys.free(dropped);
      return;
    }
    setItemCount(ent, index, have - dropped.count);
    G_CheckPowerArmor(ent, sys);
  },
  /** Drop_Weapon */
  Drop_Weapon(ent, item, sys) {
    const index = item.id;
    // see if we're already using it
    if ((index === persWeapon(ent) || index === newWeapon(ent)) && itemCount(ent, index) === 1) {
      clientPrint(ent, '$g_cant_drop_weapon');
      return;
    }
    const dropped = Drop_Item(ent, item, sys);
    dropped.spawnflags |= SPAWNFLAG_ITEM_DROPPED_PLAYER;
    dropped.svflags &= ~ServerFlags.Instanced;
    setItemCount(ent, index, itemCount(ent, index) - 1);
  },
  /** Drop_PowerArmor */
  Drop_PowerArmor(ent, item, sys) {
    if (ent.flags & EntityFlags.PowerArmor && itemCount(ent, item.id) === 1) Use_PowerArmor(ent, sys);
    Drop_General(ent, item, sys);
  },
};

const dead = (ent: Entity) => ent.health <= 0 || !!ent.deadflag;
const setNoWeaponChains = (ent: Entity, value: boolean) => {
  (ent.client as { no_weapon_chains?: boolean }).no_weapon_chains = value;
};

/** it->use(ent, it), for the uses that are ported. */
export function useItem(ent: Entity, it: ItemDef, sys: EntitySystem): void {
  USES[it.use!]?.(ent, it, sys);
}

/** SpawnItem + Touch_Item: give an item as if it were picked up, then free it. */
function spawnAndTouch(ent: Entity, it: ItemDef, sys: EntitySystem): void {
  const itEnt = sys.spawn();
  itEnt.classname = it.classname ?? '';
  spawnItem(itEnt, it, sys, touchItem(sys));
  // since some items don't actually spawn when you say to
  if (!itEnt.inUse) return;
  Touch_Item(itEnt, ent, sys);
  if (itEnt.inUse) sys.free(itEnt);
}

/** Cmd_Give_f: give items to a client (single player, so no cheat check). */
function Cmd_Give_f(ent: Entity, a: Args, sys: EntitySystem): void {
  const name = a.args;
  const giveAll = eq(name, 'all');

  if (giveAll || eq(a.argv(1), 'health')) {
    ent.health = a.argc === 3 ? atoi(a.argv(2)) : ent.max_health;
    if (!giveAll) return;
  }

  if (giveAll || eq(name, 'weapons')) {
    for (const it of ITEMLIST) {
      if (!it?.pickup || !(it.flags & ItemFlag.Weapon)) continue;
      setItemCount(ent, it.id, itemCount(ent, it.id) + 1);
    }
    if (!giveAll) return;
  }

  if (giveAll || eq(name, 'ammo')) {
    if (giveAll) spawnAndTouch(ent, ITEMLIST[ItemId.IT_ITEM_PACK]!, sys);
    for (const it of ITEMLIST) {
      if (!it?.pickup || !(it.flags & ItemFlag.Ammo)) continue;
      Add_Ammo(ent, it, 1000);
    }
    if (!giveAll) return;
  }

  if (giveAll || eq(name, 'armor')) {
    setItemCount(ent, ItemId.IT_ARMOR_JACKET, 0);
    setItemCount(ent, ItemId.IT_ARMOR_COMBAT, 0);
    setItemCount(ent, ItemId.IT_ARMOR_BODY, 200); // bodyarmor_info.max_count
    if (!giveAll) return;
  }

  if (giveAll) {
    spawnAndTouch(ent, ITEMLIST[ItemId.IT_ITEM_POWER_SHIELD]!, sys);
    for (const it of ITEMLIST) {
      if (!it?.pickup) continue;
      if (it.flags & (ItemFlag.Armor | ItemFlag.Weapon | ItemFlag.Ammo | ItemFlag.NotGiveable | ItemFlag.Tech)) continue;
      if (it.pickup === 'CTFPickup_Flag') continue;
      if (it.flags & ItemFlag.Health && !it.use) continue;
      setItemCount(ent, it.id, it.flags & ItemFlag.Key ? 8 : 1);
    }
    G_CheckPowerArmor(ent, sys);
    return;
  }

  const it = FindItem(name) ?? FindItem(a.argv(1)) ?? FindItemByClassname(a.argv(1));
  if (!it) {
    clientPrint(ent, '$g_unknown_item');
    return;
  }
  if (it.flags & ItemFlag.NotGiveable) {
    clientPrint(ent, '$g_not_giveable');
    return;
  }
  if (!it.pickup) {
    setItemCount(ent, it.id, 1);
    return;
  }
  if (it.flags & ItemFlag.Ammo) {
    setItemCount(ent, it.id, a.argc === 3 ? atoi(a.argv(2)) : itemCount(ent, it.id) + it.quantity);
  } else {
    spawnAndTouch(ent, it, sys);
  }
}

/** Cmd_Use_f: use an inventory item. */
function Cmd_Use_f(ent: Entity, a: Args, sys: EntitySystem): void {
  if (dead(ent)) return;
  const s = a.args;
  const cmd = a.argv(0);
  const it = eq(cmd, 'use_index') || eq(cmd, 'use_index_only') ? ITEMLIST[atoi(s)] ?? null : FindItem(s);
  if (!it) {
    clientPrint(ent, '$g_unknown_item_name');
    return;
  }
  if (!it.use) {
    clientPrint(ent, '$g_item_not_usable');
    return;
  }
  // Paril: Use_Weapon handles weapon availability
  if (!(it.flags & ItemFlag.Weapon) && !itemCount(ent, it.id)) {
    clientPrint(ent, '$g_out_of_item');
    return;
  }
  // allow weapon chains for use
  setNoWeaponChains(ent, cmd !== 'use' && cmd !== 'use_index');
  useItem(ent, it, sys);
  ValidateSelectedItem(ent, sys);
}

/** Cmd_Drop_f: drop an inventory item. */
function Cmd_Drop_f(ent: Entity, a: Args, sys: EntitySystem): void {
  if (dead(ent)) return;
  const s = a.args;
  if (eq(s, 'tech')) return; // CTF techs are not ported
  const it = eq(a.argv(0), 'drop_index') ? ITEMLIST[atoi(s)] ?? null : FindItem(s);
  if (!it) {
    clientPrint(ent, `Unknown item : ${s}\n`);
    return;
  }
  const drop = it.drop ? DROPS[it.drop] : undefined;
  if (!drop) {
    clientPrint(ent, '$g_item_not_droppable');
    return;
  }
  if (!itemCount(ent, it.id)) {
    clientPrint(ent, '$g_out_of_item');
    return;
  }
  drop(ent, it, sys);
  ValidateSelectedItem(ent, sys);
}

/** Cmd_InvUse_f */
function Cmd_InvUse_f(ent: Entity, sys: EntitySystem): void {
  if (dead(ent)) return;
  ValidateSelectedItem(ent, sys);
  const selected = ent.client!.pers.selected_item ?? ItemId.IT_NULL;
  if (selected === ItemId.IT_NULL) {
    clientPrint(ent, '$g_no_item_to_use');
    return;
  }
  const it = ITEMLIST[selected]!;
  if (!it.use) {
    clientPrint(ent, '$g_item_not_usable');
    return;
  }
  // don't allow weapon chains for invuse
  setNoWeaponChains(ent, true);
  useItem(ent, it, sys);
  ValidateSelectedItem(ent, sys);
}

/** Cmd_InvDrop_f */
function Cmd_InvDrop_f(ent: Entity, sys: EntitySystem): void {
  if (dead(ent)) return;
  ValidateSelectedItem(ent, sys);
  const selected = ent.client!.pers.selected_item ?? ItemId.IT_NULL;
  if (selected === ItemId.IT_NULL) {
    clientPrint(ent, '$g_no_item_to_drop');
    return;
  }
  const it = ITEMLIST[selected]!;
  const drop = it.drop ? DROPS[it.drop] : undefined;
  if (!drop) {
    clientPrint(ent, '$g_item_not_droppable');
    return;
  }
  drop(ent, it, sys);
  ValidateSelectedItem(ent, sys);
}

/** Cmd_WeapNext_f (step 1) and Cmd_WeapPrev_f (step -1). */
function Cmd_WeapStep_f(ent: Entity, step: 1 | -1, sys: EntitySystem): void {
  if (dead(ent)) return;
  const selected = persWeapon(ent);
  if (!selected) return;
  // don't allow weapon chains for weapnext/weapprev
  setNoWeaponChains(ent, true);
  // scan for the next valid one
  for (let i = ItemId.IT_NULL + 1; i <= ItemId.IT_TOTAL; i++) {
    const index = step > 0 ? (selected + i) % ItemId.IT_TOTAL : (selected + ItemId.IT_TOTAL - i) % ItemId.IT_TOTAL;
    if (!itemCount(ent, index)) continue;
    const it = ITEMLIST[index];
    if (!it?.use) continue;
    if (!(it.flags & ItemFlag.Weapon)) continue;
    useItem(ent, it, sys);
    if (newWeapon(ent) === index) return; // successful
  }
}

/** Cmd_WeapLast_f */
function Cmd_WeapLast_f(ent: Entity, sys: EntitySystem): void {
  if (dead(ent)) return;
  const last = lastWeapon(ent);
  if (!persWeapon(ent) || !last) return;
  // don't allow weapon chains for weaplast
  setNoWeaponChains(ent, true);
  if (!itemCount(ent, last)) return;
  const it = ITEMLIST[last]!;
  if (!it.use || !(it.flags & ItemFlag.Weapon)) return;
  useItem(ent, it, sys);
}

/** Cmd_Kill_f */
function Cmd_Kill_f(ent: Entity, sys: EntitySystem): void {
  if (sys.timeSeconds - (ent.client!.respawn_time ?? 0) < 5) return;
  ent.flags &= ~EntityFlags.GodMode;
  ent.health = 0;
  ent.die?.(ent, ent, ent, 100000, ZERO_VEC3, DamageMod.SUICIDE);
}

/** Cmd_PutAway_f: close the scoreboard, help and inventory. */
function Cmd_PutAway_f(ent: Entity): void {
  const client = ent.client! as { showscores?: boolean; showhelp?: boolean; showinventory?: boolean };
  client.showscores = false;
  client.showhelp = false;
  client.showinventory = false;
}

/** Cmd_God_f, Cmd_Notarget_f: toggle a flag. */
function toggleFlag(ent: Entity, flag: number, what: string): void {
  ent.flags ^= flag;
  clientPrint(ent, `${what} ${ent.flags & flag ? 'ON' : 'OFF'}\n`);
}

/** Cmd_Noclip_f */
function Cmd_Noclip_f(ent: Entity): void {
  if (ent.movetype === MoveType.Noclip) {
    ent.movetype = MoveType.Walk;
    clientPrint(ent, 'noclip OFF\n');
  } else {
    ent.movetype = MoveType.Noclip;
    clientPrint(ent, 'noclip ON\n');
  }
}

/** ClientCommand: run a client's console line, `args` its words. */
export function ClientCommand(ent: Entity, words: readonly string[], sys: EntitySystem): void {
  if (!ent.client) return; // not fully in game yet
  const a = makeArgs(words);
  const cmd = a.argv(0).toLowerCase();

  if ((sys.level as { intermissiontime?: number }).intermissiontime) return;

  switch (cmd) {
    case 'use': case 'use_only': case 'use_index': case 'use_index_only':
      return Cmd_Use_f(ent, a, sys);
    case 'drop': case 'drop_index': return Cmd_Drop_f(ent, a, sys);
    case 'give': return Cmd_Give_f(ent, a, sys);
    case 'god': return toggleFlag(ent, EntityFlags.GodMode, 'godmode');
    case 'notarget': return toggleFlag(ent, EntityFlags.NoTarget, 'notarget');
    case 'noclip': return Cmd_Noclip_f(ent);
    case 'invnext': return SelectNextItem(ent, IF_ANY, sys);
    case 'invprev': return SelectPrevItem(ent, IF_ANY, sys);
    case 'invnextw': return SelectNextItem(ent, ItemFlag.Weapon, sys);
    case 'invprevw': return SelectPrevItem(ent, ItemFlag.Weapon, sys);
    case 'invnextp': return SelectNextItem(ent, ItemFlag.Powerup, sys);
    case 'invprevp': return SelectPrevItem(ent, ItemFlag.Powerup, sys);
    case 'invuse': return Cmd_InvUse_f(ent, sys);
    case 'invdrop': return Cmd_InvDrop_f(ent, sys);
    case 'weapprev': return Cmd_WeapStep_f(ent, -1, sys);
    case 'weapnext': return Cmd_WeapStep_f(ent, 1, sys);
    case 'weaplast': case 'lastweap': return Cmd_WeapLast_f(ent, sys);
    case 'kill': return Cmd_Kill_f(ent, sys);
    case 'score':
    case 'help': return toggleScoreboard(ent, sys);
    case 'putaway': return Cmd_PutAway_f(ent);
    default:
      // say, score, help, inven and the rest: nothing the game here keeps
      return;
  }
}

// Callbacks entities hold, named so a save can restore them.
const Drop_Item_touch = bound('player/commands:Drop_Item_touch', (sys: EntitySystem): NonNullable<Entity['touch']> => (self, other) => {
    if (other === self.owner) return;
    Touch_Item(self, other, sys);
  });
const Drop_Item_think = bound('player/commands:Drop_Item_think', (sys: EntitySystem): NonNullable<Entity['think']> => (self) => {
    self.touch = touchItem(sys);
    if (sys.deathmatch) {
      self.nextthink = sys.timeSeconds + 29;
      self.think = freeThink(sys);
      sys.scheduleThink(self, self.nextthink);
    }
  });

saveables('player/commands', { Drop_General });

const freeThink = bound('player/commands:free', (sys: EntitySystem) => (e: Entity) => sys.free(e));

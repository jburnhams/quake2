// =================================================================
// Quake II - Item Registration
// =================================================================

import { SpawnRegistry } from './spawn.js';
import { GameExports } from '../index.js';
import {
    WEAPON_ITEMS,
    HEALTH_ITEMS,
    ARMOR_ITEMS,
    POWERUP_ITEMS,
    KEY_ITEMS,
    POWER_ARMOR_ITEMS,
    FLAG_ITEMS
} from '../inventory/items.js';
import { createWeaponPickupEntity } from './items/weapons.js';
export { createWeaponPickupEntity } from './items/weapons.js';
import { createHealthPickupEntity } from './items/health.js';
import { createArmorPickupEntity } from './items/armor.js';
import { createPowerupPickupEntity } from './items/powerups.js';
import { createKeyPickupEntity } from './items/keys.js';
import { createAmmoPickupEntity } from './items/ammo.js';
import { createPowerArmorPickupEntity } from './items/powerArmor.js';
import { createFlagPickupEntity } from '../modes/ctf/flag.js';
import { AmmoItemId } from '../inventory/ammo.js';
import { Entity } from './entity.js';
import { ITEMLIST, type ItemDef } from '../items/itemlist.js';
import { spawnItem, findItemByClassname, ITEM_CLASSNAME_ALIASES } from './items/spawnItem.js';
import { bound } from '../save/saveable.js';
import type { EntitySystem } from './system.js';
import { portedPickup, touchItem } from './items/touch.js';

/** The port's pickup for an item: the touch its own pickup entity has, if it has one. */
function legacyPickups(game: GameExports): Map<string, () => Partial<Entity>> {
    const pickups = new Map<string, () => Partial<Entity>>();
    for (const item of Object.values(WEAPON_ITEMS)) pickups.set(item.id, () => createWeaponPickupEntity(game, item));
    for (const item of Object.values(HEALTH_ITEMS)) pickups.set(item.id, () => createHealthPickupEntity(game, item));
    for (const item of Object.values(ARMOR_ITEMS)) pickups.set(item.id, () => createArmorPickupEntity(game, item));
    for (const item of Object.values(POWERUP_ITEMS)) pickups.set(item.id, () => createPowerupPickupEntity(game, item));
    for (const item of Object.values(POWER_ARMOR_ITEMS)) pickups.set(item.id, () => createPowerArmorPickupEntity(game, item));
    // The port named the keys key_blue..key_yellow; the game's classnames are key_blue_key and so on.
    for (const item of Object.values(KEY_ITEMS)) pickups.set(`${item.id}_key`, () => createKeyPickupEntity(game, item));
    for (const ammoId of Object.values(AmmoItemId)) pickups.set(ammoId, () => createAmmoPickupEntity(game, ammoId));
    for (const item of Object.values(FLAG_ITEMS)) pickups.set(item.id, () => createFlagPickupEntity(game, item));
    return pickups;
}

/** Each game's own pickups: a legacy touch is bound to the GameExports its item was registered with. */
const gamePickups = new WeakMap<EntitySystem, Map<string, () => Partial<Entity>>>();
const legacyTouches = new Map<string, (sys: EntitySystem) => NonNullable<Entity['touch']>>();

function legacyTouch(classname: string, pickups: Map<string, () => Partial<Entity>>, sys: EntitySystem): Entity['touch'] {
    gamePickups.set(sys, pickups);
    return legacyTouches.get(classname)?.(sys);
}

// named for every item up front, so a save can restore one before any has spawned
for (const id of [
    ...[WEAPON_ITEMS, HEALTH_ITEMS, ARMOR_ITEMS, POWERUP_ITEMS, POWER_ARMOR_ITEMS, FLAG_ITEMS].flatMap((items) => Object.values(items).map((i) => i.id)),
    ...Object.values(KEY_ITEMS).map((i) => `${i.id}_key`),
    ...Object.values(AmmoItemId),
]) {
    if (!legacyTouches.has(id)) {
        legacyTouches.set(id, bound(`entities/items:${id}`, (sys) => gamePickups.get(sys)?.get(id)?.().touch as NonNullable<Entity['touch']>));
    }
}

/**
 * ED_CallSpawn's item half: every classname in itemlist (and its three old aliases) spawns
 * through SpawnItem. A touch is Touch_Item for the items whose pickup is ported (entities/items/touch.ts),
 * and the port's own pickup for the rest.
 */
export function registerItemSpawns(game: GameExports, registry: SpawnRegistry) {
    const pickups = legacyPickups(game);
    // (the audit registers with a stub game)
    if (game.entities) gamePickups.set(game.entities, pickups);
    const register = (classname: string, def: ItemDef) => {
        registry.register(classname, (entity: Entity, context) => {
            const ported = portedPickup(def);
            const touch: Entity['touch'] = ported
                ? touchItem(context.entities)
                : legacyTouch(def.classname ?? '', pickups, context.entities);
            spawnItem(entity, def, context.entities, touch);
        });
    };
    for (const def of ITEMLIST) if (def?.classname) register(def.classname, def);
    for (const [alias, classname] of Object.entries(ITEM_CLASSNAME_ALIASES)) register(alias, findItemByClassname(classname)!);
}

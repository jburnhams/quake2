import { bound } from '../save/saveable.js';
import type { Entity } from '../entities/entity.js';
import type { SpawnRegistry } from '../entities/spawn.js';
import type { EntitySystem } from '../entities/system.js';
import type { GameExports } from '../index.js';
import type { KeyId } from '../inventory/playerInventory.js';
import { ItemId, type ItemDef } from '../items/itemlist.js';
import { ItemFlag, spawnItem } from '../entities/items/spawnItem.js';

/**
 * Definition of a mod-specific item (key, ammo, weapon, powerup) registered by a {@link GameModPlugin}.
 */
export interface ModItemDef {
  readonly classname: string;
  readonly useName: string;
  readonly worldModel: string;
  readonly pickupSound?: string;
  readonly icon?: string;
  /** Bitmask of {@link ItemFlag} values (defaults to `ItemFlag.Key` if classname starts with `key_`). */
  readonly flags?: number;
  readonly quantity?: number;
  readonly precaches?: string;
  readonly worldModelFlags?: number;
  /** Optional custom pickup callback; return true if the item was picked up. */
  readonly pickup?: (ent: Entity, other: Entity, sys: EntitySystem) => boolean;
}

/**
 * A pluggable Quake II game mod (the TypeScript equivalent of a mod's `gamex86.dll`).
 *
 * Plugins extend a `@quake2ts/game` instance with mod-specific entity spawn functions,
 * custom items/keys/weapons, and lifecycle hooks without hardcoding third-party mods
 * into core `@quake2ts/game`.
 */
export interface GameModPlugin {
  /** Mod directory name (case-insensitive), e.g. `'zaero'`, `'smd'`. */
  readonly id: string;
  /** Human-readable display name, e.g. `'Zaero'`, `'Slight Mechanical Destruction'`. */
  readonly name: string;
  /** Additional mod directory aliases this plugin also applies to. */
  readonly aliases?: readonly string[];
  /** Custom items/keys/weapons provided by this mod. */
  readonly items?: readonly ModItemDef[];
  /** Register mod-specific entity spawn functions (may add new classnames or override defaults). */
  registerSpawns?(registry: SpawnRegistry, game: GameExports): void;
  /** Called once after default and plugin spawns are registered. */
  onInit?(game: GameExports): void;
  /** Called when the game shuts down. */
  onShutdown?(game: GameExports): void;
}

/**
 * Registry mapping Quake II `gamedir` identifiers to {@link GameModPlugin} instances.
 */
export class GamePluginRegistry {
  private readonly byId = new Map<string, GameModPlugin>();
  private readonly plugins: GameModPlugin[] = [];

  register(plugin: GameModPlugin): void {
    const key = plugin.id.toLowerCase();
    if (!this.byId.has(key)) {
      this.plugins.push(plugin);
    }
    this.byId.set(key, plugin);
    if (plugin.aliases) {
      for (const alias of plugin.aliases) {
        this.byId.set(alias.toLowerCase(), plugin);
      }
    }
  }

  get(gameDir: string): GameModPlugin | undefined {
    return this.byId.get(gameDir.toLowerCase());
  }

  resolve(gameDir: string): GameModPlugin[] {
    const plugin = this.get(gameDir);
    return plugin ? [plugin] : [];
  }

  list(): readonly GameModPlugin[] {
    return this.plugins;
  }
}

const EF_ROTATE = 1 << 0;

/** Convert a {@link ModItemDef} into a core {@link ItemDef} for precaching and `trigger_key` lookup. */
export function toItemDef(modItem: ModItemDef): ItemDef {
  const defaultFlags = modItem.classname.startsWith('key_') ? ItemFlag.Key | ItemFlag.StayCoop : 0;
  return {
    id: ItemId.IT_NULL,
    classname: modItem.classname,
    pickup: null,
    use: null,
    drop: null,
    weaponthink: null,
    pickup_sound: modItem.pickupSound ?? (modItem.classname.startsWith('key_') ? 'items/pkup.wav' : 'misc/am_pkup.wav'),
    world_model: modItem.worldModel,
    world_model_flags: modItem.worldModelFlags ?? EF_ROTATE,
    view_model: null,
    icon: modItem.icon ?? null,
    use_name: modItem.useName,
    pickup_name: modItem.useName,
    pickup_name_definite: modItem.useName,
    quantity: modItem.quantity ?? 0,
    ammo: ItemId.IT_NULL,
    chain: ItemId.IT_NULL,
    flags: modItem.flags ?? defaultFlags,
    vwep_model: null,
    armor_info: null,
    tag: 0,
    precaches: modItem.precaches ?? '',
    sort_id: 0,
    quantity_warn: 0,
  };
}

const SPAWNFLAG_ITEM_DROPPED = 0x10000;
const SPAWNFLAG_ITEM_DROPPED_PLAYER = 0x20000;
const SPAWNFLAG_ITEM_TARGETS_USED = 0x40000;

/**
 * Normalize a key classname to the inventory key identity expected by `trigger_key`.
 * Preserves literal classnames for custom mod keys while mapping built-in `key_*_key` overrides.
 */
function normalizeKeyId(classname: string): KeyId {
  return classname.replace(/^(key_(?:blue|red|green|yellow))_key$/, '$1') as KeyId;
}

/**
 * Apply a {@link GameModPlugin}'s items and entity spawns to a running game instance.
 */
export function applyGameModPlugin(
  plugin: GameModPlugin,
  registry: SpawnRegistry,
  game: GameExports,
): void {
  const sys = game.entities;

  if (plugin.items) {
    for (const modItem of plugin.items) {
      const def = toItemDef(modItem);
      sys.registerModItem(def);
      const isKey = (def.flags & ItemFlag.Key) !== 0;

      // named when the item is registered, so a save can restore one before any has spawned
      if (sys) {
        let touches = modTouches.get(sys);
        if (!touches) modTouches.set(sys, (touches = new Map()));
      touches.set(modItem.classname, (self, other) => {
        if (!other?.client) return;
        let pickedUp = false;
        if (modItem.pickup) {
          pickedUp = modItem.pickup(self, other, sys);
        } else if (isKey) {
          const keys = other.client.inventory.keys as Set<KeyId>;
          const keyId = normalizeKeyId(modItem.classname);
          if (sys.coop && keys.has(keyId)) return;
          keys.add(keyId);
          pickedUp = true;
        } else {
          // Do not consume non-key items without a pickup handler granting their contents
          return;
        }
        if (!pickedUp) return;

        if (def.pickup_sound) {
          sys.sound(other, 3, def.pickup_sound, 1, 1, 0);
        }
        sys.engine.centerprintf?.(other, `Picked up ${modItem.useName}`);

        if (!(self.spawnflags & SPAWNFLAG_ITEM_TARGETS_USED)) {
          sys.useTargets(self, other);
          self.spawnflags |= SPAWNFLAG_ITEM_TARGETS_USED;
        }

        const isDropped = !!(self.spawnflags & (SPAWNFLAG_ITEM_DROPPED | SPAWNFLAG_ITEM_DROPPED_PLAYER));
        const shouldRemove = sys.coop
          ? isDropped || !(def.flags & ItemFlag.StayCoop)
          : !sys.deathmatch || isDropped;
        if (shouldRemove) {
          sys.free(self);
        }
      });
        modTouch(modItem.classname);
      }

      registry.register(modItem.classname, (entity, context) => {
        const es = context.entities;
        spawnItem(entity, def, es, modTouch(modItem.classname)(es));
      });
    }
  }

  plugin.registerSpawns?.(registry, game);
  plugin.onInit?.(game);
}

export {
  auditEntityLump,
  classifyEntity,
  mergeEntityAudits,
  type AggregatedEntityAudit,
  type AggregatedMissingKeyItem,
  type AggregatedUnsupportedEntity,
  type AuditEntityLumpOptions,
  type EntityAuditReport,
  type EntityCategory,
  type MissingKeyItemEntry,
  type UnsupportedEntityEntry,
} from './audit.js';

/** Each game's mod item pickups, and the name a save holds each by. */
const modTouches = new WeakMap<EntitySystem, Map<string, NonNullable<Entity['touch']>>>();
const modTouchNames = new Map<string, (sys: EntitySystem) => NonNullable<Entity['touch']>>();

function modTouch(classname: string): (sys: EntitySystem) => NonNullable<Entity['touch']> {
  let touch = modTouchNames.get(classname);
  if (!touch) {
    touch = bound(`plugins:${classname}`, (sys) => modTouches.get(sys)?.get(classname) as NonNullable<Entity['touch']>);
    modTouchNames.set(classname, touch);
  }
  return touch;
}

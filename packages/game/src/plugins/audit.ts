import { parseEntityLump, registerDefaultSpawns, SpawnRegistry } from '../entities/spawn.js';
import { findItemByClassname } from '../entities/items/spawnItem.js';
import { toItemDef, type GameModPlugin } from './index.js';

export type EntityCategory = 'monster' | 'item' | 'func' | 'trigger' | 'target' | 'misc' | 'other';

export interface UnsupportedEntityEntry {
  readonly classname: string;
  readonly count: number;
  readonly category: EntityCategory;
}

export interface MissingKeyItemEntry {
  readonly item: string;
  readonly count: number;
}

export interface EntityAuditReport {
  readonly totalEntities: number;
  readonly supportedCount: number;
  readonly unsupportedCount: number;
  readonly unsupported: readonly UnsupportedEntityEntry[];
  readonly missingItems: readonly MissingKeyItemEntry[];
}

export interface AggregatedUnsupportedEntity extends UnsupportedEntityEntry {
  readonly maps: readonly string[];
}

export interface AggregatedMissingKeyItem extends MissingKeyItemEntry {
  readonly maps: readonly string[];
}

export interface AggregatedEntityAudit {
  readonly mapCount: number;
  readonly totalEntities: number;
  readonly supportedCount: number;
  readonly unsupportedCount: number;
  readonly unsupported: readonly AggregatedUnsupportedEntity[];
  readonly missingItems: readonly AggregatedMissingKeyItem[];
}

export interface AuditEntityLumpOptions {
  /** Active mod plugins to include in the supported spawn/item registry. */
  readonly plugins?: readonly GameModPlugin[];
  /** Include compiler-only editor entities such as `func_group` (default: false). */
  readonly includeEditorEntities?: boolean;
}

const EDITOR_ONLY_ENTITIES = new Set(['func_group']);

export function classifyEntity(classname: string): EntityCategory {
  if (classname.startsWith('monster_')) return 'monster';
  if (
    classname.startsWith('item_') ||
    classname.startsWith('weapon_') ||
    classname.startsWith('ammo_') ||
    classname.startsWith('key_')
  ) {
    return 'item';
  }
  if (classname.startsWith('func_')) return 'func';
  if (classname.startsWith('trigger_')) return 'trigger';
  if (classname.startsWith('target_')) return 'target';
  if (classname.startsWith('misc_')) return 'misc';
  return 'other';
}

/**
 * Build a lightweight spawn + mod-item registry for auditing without instantiating a full game world.
 */
function buildAuditRegistry(plugins?: readonly GameModPlugin[]): {
  registry: SpawnRegistry;
  modItems: Set<string>;
} {
  const registry = new SpawnRegistry();
  // Passing a truthy stub allows registerItemSpawns to register all built-in item classnames.
  registerDefaultSpawns(registry, {} as never);
  const modItems = new Set<string>();

  if (plugins) {
    for (const plugin of plugins) {
      if (plugin.items) {
        for (const modItem of plugin.items) {
          const def = toItemDef(modItem);
          if (def.classname) {
            modItems.add(def.classname);
            registry.register(def.classname, () => {});
          }
        }
      }
      plugin.registerSpawns?.(registry, {} as never);
    }
  }

  return { registry, modItems };
}

/**
 * Audit a raw BSP entity lump string against default `@quake2ts/game` spawns plus any supplied mod plugins.
 */
export function auditEntityLump(
  rawEntityText: string,
  options?: AuditEntityLumpOptions,
): EntityAuditReport {
  const { registry, modItems } = buildAuditRegistry(options?.plugins);
  const includeEditor = options?.includeEditorEntities ?? false;
  const parsed = parseEntityLump(rawEntityText);

  const unsupportedCounts = new Map<string, number>();
  const missingItemCounts = new Map<string, number>();
  let totalEntities = 0;
  let supportedCount = 0;
  let unsupportedCount = 0;

  for (const dict of parsed) {
    const classname = dict.classname;
    if (!classname) continue;
    if (!includeEditor && EDITOR_ONLY_ENTITIES.has(classname)) continue;

    totalEntities++;
    if (registry.get(classname)) {
      supportedCount++;
      if (classname === 'trigger_key' && dict.item) {
        const known = modItems.has(dict.item) || Boolean(findItemByClassname(dict.item));
        if (!known) {
          missingItemCounts.set(dict.item, (missingItemCounts.get(dict.item) ?? 0) + 1);
        }
      }
    } else {
      unsupportedCount++;
      unsupportedCounts.set(classname, (unsupportedCounts.get(classname) ?? 0) + 1);
    }
  }

  const unsupported: UnsupportedEntityEntry[] = [...unsupportedCounts.entries()]
    .map(([classname, count]) => ({ classname, count, category: classifyEntity(classname) }))
    .sort((a, b) => b.count - a.count || a.classname.localeCompare(b.classname));

  const missingItems: MissingKeyItemEntry[] = [...missingItemCounts.entries()]
    .map(([item, count]) => ({ item, count }))
    .sort((a, b) => b.count - a.count || a.item.localeCompare(b.item));

  return {
    totalEntities,
    supportedCount,
    unsupportedCount,
    unsupported,
    missingItems,
  };
}

/**
 * Merge per-map {@link EntityAuditReport}s into a single mod/PAK summary with per-classname map lists.
 */
export function mergeEntityAudits(
  reports: readonly { readonly map: string; readonly report: EntityAuditReport }[],
): AggregatedEntityAudit {
  let totalEntities = 0;
  let supportedCount = 0;
  let unsupportedCount = 0;

  const unsupportedByClass = new Map<string, { count: number; category: EntityCategory; maps: Set<string> }>();
  const missingByItem = new Map<string, { count: number; maps: Set<string> }>();

  for (const { map, report } of reports) {
    totalEntities += report.totalEntities;
    supportedCount += report.supportedCount;
    unsupportedCount += report.unsupportedCount;

    for (const entry of report.unsupported) {
      let acc = unsupportedByClass.get(entry.classname);
      if (!acc) {
        acc = { count: 0, category: entry.category, maps: new Set() };
        unsupportedByClass.set(entry.classname, acc);
      }
      acc.count += entry.count;
      acc.maps.add(map);
    }

    for (const entry of report.missingItems) {
      let acc = missingByItem.get(entry.item);
      if (!acc) {
        acc = { count: 0, maps: new Set() };
        missingByItem.set(entry.item, acc);
      }
      acc.count += entry.count;
      acc.maps.add(map);
    }
  }

  const unsupported: AggregatedUnsupportedEntity[] = [...unsupportedByClass.entries()]
    .map(([classname, acc]) => ({
      classname,
      count: acc.count,
      category: acc.category,
      maps: [...acc.maps].sort(),
    }))
    .sort((a, b) => b.count - a.count || a.classname.localeCompare(b.classname));

  const missingItems: AggregatedMissingKeyItem[] = [...missingByItem.entries()]
    .map(([item, acc]) => ({
      item,
      count: acc.count,
      maps: [...acc.maps].sort(),
    }))
    .sort((a, b) => b.count - a.count || a.item.localeCompare(b.item));

  return {
    mapCount: reports.length,
    totalEntities,
    supportedCount,
    unsupportedCount,
    unsupported,
    missingItems,
  };
}

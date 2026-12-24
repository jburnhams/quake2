/**
 * The goal graph: what the entity lump says must happen before something else can.
 * Targets and targetnames become a requirement tree per entity (3.21's G_UseTargets chains).
 */
import type { MapEntity, Point } from './entities.js';

export type ActionKind = 'touch' | 'shoot' | 'pickup' | 'kill';

export type Requirement =
  | { readonly kind: 'action'; readonly action: ActionKind; readonly entity: number }
  /** nothing to do: it happens by itself */
  | { readonly kind: 'auto' }
  /** cannot be brought about from inside this level */
  | { readonly kind: 'external'; readonly reason: string }
  | { readonly kind: 'all' | 'any'; readonly of: readonly Requirement[] };

export interface PrecedenceEdge {
  readonly before: number;
  readonly after: number;
}

export interface GoalItem {
  readonly id: number;
  readonly classname: string;
  readonly position: Point;
}

export interface GoalGraph {
  readonly entities: ReadonlyMap<number, MapEntity>;
  /** target_changelevel entities */
  readonly exits: readonly MapEntity[];
  readonly secrets: readonly MapEntity[];
  readonly goals: readonly MapEntity[];
  readonly keys: readonly MapEntity[];
  readonly monsters: readonly GoalItem[];
  readonly items: readonly GoalItem[];
  /** the entities whose use fires `id` */
  activators(id: number): readonly MapEntity[];
  /** what must happen for `id` to be used (fire, open, be destroyed) */
  requirement(id: number): Requirement;
  /** every "a must happen before b" pair on the way to `id` (alternatives are all listed) */
  precedence(id: number): PrecedenceEdge[];
}

const TRIGGER_TRIGGERED = 4;

export function buildGoalGraph(list: readonly MapEntity[]): GoalGraph {
  const entities = new Map(list.map((e) => [e.id, e]));
  const byTarget = new Map<string, MapEntity[]>();
  for (const e of list) {
    // a monster's target naming a path_corner or point_combat is where it walks, not something it fires
    const walks = e.classname.startsWith('monster_') &&
      list.some((o) => o.props['targetname'] === e.props['target'] && (o.classname === 'path_corner' || o.classname === 'point_combat'));
    const names = e.classname === 'path_corner' || e.classname === 'point_combat'
      ? [e.props['pathtarget']]
      : [walks ? undefined : e.props['target'], e.props['deathtarget']];
    for (const name of names) {
      if (!name) continue;
      const group = byTarget.get(name) ?? [];
      group.push(e);
      byTarget.set(name, group);
    }
  }
  const activators = (id: number): MapEntity[] => {
    const name = entities.get(id)?.props['targetname'];
    return name ? (byTarget.get(name) ?? []).filter((e) => e.id !== id) : [];
  };

  const action = (kind: ActionKind, e: MapEntity): Requirement => ({ kind: 'action', action: kind, entity: e.id });
  const any = (of: Requirement[]): Requirement => (of.length === 1 ? of[0]! : { kind: 'any', of });
  const all = (of: Requirement[]): Requirement => (of.length === 1 ? of[0]! : { kind: 'all', of });

  /** what makes `e` fire its own targets */
  function fires(e: MapEntity, seen: Set<number>): Requirement {
    if (seen.has(e.id)) return { kind: 'external', reason: `cycle at entity ${e.id}` };
    seen = new Set(seen).add(e.id);
    const users = () => usedBy(e, seen);
    if (e.classname === 'trigger_once' || e.classname === 'trigger_multiple') {
      const touch = action('touch', e);
      return e.spawnflags & TRIGGER_TRIGGERED ? all([users(), touch]) : touch;
    }
    if (e.classname === 'func_button') return action(Number(e.props['health'] ?? 0) > 0 ? 'shoot' : 'touch', e);
    if (e.classname === 'func_explosive') return Number(e.props['health'] ?? 0) > 0 && !e.props['targetname'] ? action('shoot', e) : users();
    if (e.classname === 'trigger_always' || e.classname === 'func_timer') return { kind: 'auto' };
    if (e.classname.startsWith('monster_')) return action('kill', e);
    if (/^(item_|key_|weapon_|ammo_)/.test(e.classname)) return action('pickup', e);
    if (e.classname === 'trigger_key') {
      const keys = list.filter((k) => k.classname === e.props['item']);
      const need = keys.length
        ? any(keys.map((k) => (k.props['targetname'] ? all([usedBy(k, seen), action('pickup', k)]) : action('pickup', k))))
        : ({ kind: 'external', reason: `${e.props['item']} is not in this map` } as const);
      return all([need, users()]);
    }
    if (e.classname === 'trigger_counter') {
      return all(activators(e.id).map((a) => fires(a, seen)));
    }
    if (e.classname === 'target_crosslevel_target') return { kind: 'external', reason: 'crosslevel flags from another level' };
    if (e.classname === 'func_door' || e.classname === 'func_door_rotating') {
      return e.props['targetname'] ? users() : { kind: 'external', reason: `door ${e.id} fires when opened` };
    }
    return users();
  }

  function usedBy(e: MapEntity, seen: Set<number>): Requirement {
    const from = activators(e.id);
    if (!from.length) return { kind: 'external', reason: `nothing targets ${e.classname} ${e.id}` };
    return any(from.map((a) => fires(a, seen)));
  }

  function requirement(id: number): Requirement {
    const e = entities.get(id);
    if (!e) return { kind: 'external', reason: `no entity ${id}` };
    const health = Number(e.props['health'] ?? 0) > 0;
    switch (e.classname) {
      case 'target_changelevel':
      case 'target_secret':
      case 'target_goal':
        return usedBy(e, new Set([id]));
      case 'func_door':
      case 'func_door_rotating':
      case 'func_door_secret':
        if (e.props['targetname']) return usedBy(e, new Set([id]));
        return health ? action('shoot', e) : { kind: 'auto' };
      case 'func_explosive':
        return e.props['targetname'] ? usedBy(e, new Set([id])) : health ? action('shoot', e) : { kind: 'external', reason: 'indestructible' };
      case 'func_wall':
        // only reached for walls something can remove
        return usedBy(e, new Set([id]));
      default:
        return fires(e, new Set());
    }
  }

  function precedence(id: number): PrecedenceEdge[] {
    const out: PrecedenceEdge[] = [];
    const seen = new Set<number>();
    const visit = (after: number) => {
      if (seen.has(after)) return;
      seen.add(after);
      for (const before of activators(after)) {
        out.push({ before: before.id, after });
        visit(before.id);
      }
      const e = entities.get(after);
      if (e?.classname === 'trigger_key') {
        for (const key of list.filter((k) => k.classname === e.props['item'])) {
          out.push({ before: key.id, after });
          visit(key.id);
        }
      }
    };
    visit(id);
    return out;
  }

  const of = (classname: string) => list.filter((e) => e.classname === classname);
  const items = (re: RegExp) => list.filter((e) => re.test(e.classname)).map(({ id, classname, position }) => ({ id, classname, position }));
  return {
    entities,
    exits: of('target_changelevel'),
    secrets: of('target_secret'),
    goals: of('target_goal'),
    keys: list.filter((e) => e.classname.startsWith('key_')),
    monsters: items(/^monster_/),
    items: items(/^(item_|weapon_|ammo_|key_)/),
    activators,
    requirement,
    precedence,
  };
}

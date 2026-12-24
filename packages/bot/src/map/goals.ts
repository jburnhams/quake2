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

const TRIGGER_MONSTER = 1;
const TRIGGER_TRIGGERED = 4;
const TRIGGER_TOGGLE = 8;
const TIMER_START_ON = 1;
const SECRET_ALWAYS_SHOOT = 1;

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

  const killers = (id: number): MapEntity[] => {
    const name = entities.get(id)?.props['targetname'];
    return name ? list.filter((e) => e.id !== id && e.props['killtarget'] === name) : [];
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
      // SP_trigger_once reads the old maps' bit 1 as Triggered
      const triggered = TRIGGER_TRIGGERED | TRIGGER_TOGGLE | (e.classname === 'trigger_once' ? TRIGGER_MONSTER : 0);
      // one that starts off is only switched on by its first use; any other also fires when used
      if (e.spawnflags & triggered) return all([users(), touch]);
      return activators(e.id).length ? any([touch, users()]) : touch;
    }
    if (e.classname === 'func_button') return action(Number(e.props['health'] ?? 0) > 0 ? 'shoot' : 'touch', e);
    // an unnamed one can always be shot (health defaults to 100); 3.21 only uses a named one
    if (e.classname === 'func_explosive') return e.props['targetname'] ? users() : action('shoot', e);
    if (e.classname === 'trigger_always') return { kind: 'auto' };
    if (e.classname === 'func_timer') return e.spawnflags & TIMER_START_ON ? { kind: 'auto' } : users();
    if (e.classname.startsWith('monster_')) return action('kill', e);
    if (/^(item_|key_|weapon_|ammo_)/.test(e.classname)) return action('pickup', e);
    if (e.classname === 'trigger_key') {
      const keys = list.filter((k) => k.classname === e.props['item']);
      const need = keys.length
        ? any(keys.map((k) => (k.props['targetname'] ? all([usedBy(k, seen), action('pickup', k)]) : action('pickup', k))))
        : ({ kind: 'external', reason: `${e.props['item']} is not in this map` } as const);
      return all([need, users()]);
    }
    if (e.classname === 'trigger_counter') return counted(e, seen);
    if (e.classname === 'target_crosslevel_target') return { kind: 'external', reason: 'crosslevel flags from another level' };
    if (e.classname === 'func_door' || e.classname === 'func_door_rotating') {
      return e.props['targetname'] ? users() : { kind: 'external', reason: `door ${e.id} fires when opened` };
    }
    return users();
  }

  /** whether `e` can fire its targets more than once */
  function repeats(e: MapEntity, seen: Set<number>): boolean {
    if (seen.has(e.id)) return false;
    seen.add(e.id);
    if (e.classname === 'trigger_multiple' || e.classname === 'func_button') return Number(e.props['wait'] ?? 0) >= 0;
    if (e.classname === 'func_timer') return true;
    if (e.classname.startsWith('trigger_') && e.classname !== 'trigger_relay') return false;
    if (e.classname.startsWith('monster_') || /^(item_|key_|weapon_|ammo_)/.test(e.classname)) return false;
    return activators(e.id).some((a) => repeats(a, seen));
  }

  /** trigger_counter: `count` uses (default 2), from that many activators or from one that repeats */
  function counted(e: MapEntity, seen: Set<number>): Requirement {
    const count = Number(e.props['count'] ?? 0) || 2;
    const from = activators(e.id);
    const parts = from.map((a) => fires(a, seen));
    const options = parts.filter((_, i) => repeats(from[i]!, new Set()));
    if (parts.length >= count) {
      // every choice of `count` of them, capped: a map with a huge choice gets the first few
      const choose = (start: number, picked: Requirement[]): void => {
        if (options.length >= 64) return;
        if (picked.length === count) options.push(all(picked));
        else for (let i = start; i < parts.length; i++) choose(i + 1, [...picked, parts[i]!]);
      };
      choose(0, []);
    }
    return options.length ? any(options) : { kind: 'external', reason: `counter ${e.id} needs ${count} uses` };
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
    const used = () => usedBy(e, new Set([id]));
    /** a gate a killtarget can also take away */
    const orRemoved = (r: Requirement): Requirement => {
      const removals = killers(id).map((k) => fires(k, new Set([id])));
      if (!removals.length) return r;
      return any(r.kind === 'external' ? removals : [r, ...removals]);
    };
    switch (e.classname) {
      case 'target_changelevel':
      case 'target_secret':
      case 'target_goal':
        return used();
      case 'func_door':
      case 'func_door_rotating':
        // health makes a door shootable whether or not it is also targeted
        if (e.props['targetname']) return health ? any([used(), action('shoot', e)]) : used();
        return health ? action('shoot', e) : { kind: 'auto' };
      case 'func_door_secret':
        if (!e.props['targetname']) return action('shoot', e);
        return orRemoved(e.spawnflags & SECRET_ALWAYS_SHOOT ? any([used(), action('shoot', e)]) : used());
      case 'func_explosive':
        return orRemoved(e.props['targetname'] ? used() : action('shoot', e));
      case 'func_wall':
        // only reached for walls something can remove
        return orRemoved(activators(id).length || !killers(id).length ? used() : { kind: 'external', reason: '' });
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

/**
 * What the bot aims for. The weights score the ways the search tries, and past one half they also
 * change where it goes: monsters, secrets and health or armor within a detour of the plain route
 * are added to it. At the defaults nothing is added and the search runs as it always has.
 */
import { actionNodes, planRoute, timeToGoalField, type ActionKind, type Extra, type Level, type Requirement, type Route } from '../map/index.js';

const TRIGGER_SPAWN = 2;

/** Each 0..1. */
export interface Weights {
  readonly time: number;
  readonly kills: number;
  readonly health: number;
  readonly secrets: number;
}

export const DEFAULT_WEIGHTS: Weights = { time: 0.5, kills: 0.5, health: 0.5, secrets: 0.5 };

export const WEIGHT_PRESETS = {
  balanced: DEFAULT_WEIGHTS,
  fastest: { time: 1, kills: 0, health: 0.2, secrets: 0 },
  'most kills': { time: 0.2, kills: 1, health: 0.5, secrets: 0.5 },
  safest: { time: 0.2, kills: 0.5, health: 1, secrets: 0.5 },
  secrets: { time: 0.2, kills: 0.5, health: 0.5, secrets: 1 },
} as const satisfies Record<string, Weights>;

/** Seconds of extra running a thing is worth at this weight: none up to one half, less the more time matters. */
export const detourBudget = (weight: number, time: number): number => Math.max(0, weight - 0.5) * 2 * 40 * (1 - 0.75 * time);

export interface ObjectiveRoute {
  readonly route: Route;
  /** What was added to the plain route, and what the map has of each. */
  readonly detours: { readonly monsters: number; readonly secrets: number; readonly items: number };
}

function actionsOf(r: Requirement): { action: ActionKind; entity: number }[] {
  if (r.kind === 'action') return [r];
  return r.kind === 'all' || r.kind === 'any' ? r.of.flatMap(actionsOf) : [];
}

/** `exclude`: entities not to go out of the way for (their detours failed). */
export function planObjectiveRoute(level: Level, exit: number, weights: Weights = DEFAULT_WEIGHTS, exclude: ReadonlySet<number> = new Set()): ObjectiveRoute {
  const plain = planRoute(level, exit);
  const none = { monsters: 0, secrets: 0, items: 0 };
  const { goals, movement } = level;
  const along = plain.legs.flatMap((leg) => leg.path.nodes.map((node) => ({ node, leg })));
  const action = (kind: ActionKind, entity: number): Requirement => ({ kind: 'action', action: kind, entity });
  // a trigger_spawn monster is not there until something uses it (demo1's appear on taking the shotgun)
  const kill = (id: number): Requirement => {
    const users = goals.entities.get(id)!.spawnflags & TRIGGER_SPAWN ? goals.activators(id) : [];
    if (!users.length) return action('kill', id);
    const spawn = users.map((u) => goals.requirement(u.id));
    return { kind: 'all', of: [spawn.length === 1 ? spawn[0]! : { kind: 'any', of: spawn }, action('kill', id)] };
  };
  const wanted: { type: keyof typeof none; weight: number; requirement: Requirement }[] = [
    ...goals.monsters.map((m) => ({ type: 'monsters' as const, weight: weights.kills, requirement: kill(m.id) })),
    ...goals.secrets.map((s) => ({ type: 'secrets' as const, weight: weights.secrets, requirement: goals.requirement(s.id) })),
    ...goals.items
      .filter((i) => /^item_(health|armor|adrenaline)/.test(i.classname))
      .map((i) => ({ type: 'items' as const, weight: weights.health, requirement: action('pickup', i.id) })),
  ];

  const chosen: (Extra & { type: keyof typeof none; at: number })[] = [];
  for (const { type, weight, requirement } of wanted) {
    // a pickup is only worth a short hop
    const budget = detourBudget(weight, weights.time) * (type === 'items' ? 0.4 : 1);
    if (!budget || actionsOf(requirement).some((a) => exclude.has(a.entity))) continue;
    const goal = type === 'monsters' ? actionsOf(requirement).slice(-1) : actionsOf(requirement);
    const targets = new Set(goal.flatMap((a) => [...actionNodes(level, a.entity, a.action, level.gates)]));
    if (!targets.size) continue;
    const field = timeToGoalField(movement, targets, { open: 'all' });
    let at = -1;
    let best = Infinity;
    along.forEach(({ node }, i) => {
      if (field[node]! < best) [at, best] = [i, field[node]!];
    });
    // there and back
    if (at >= 0 && best * 2 <= budget) chosen.push({ type, at, requirement, before: along[at]!.leg });
  }
  if (!chosen.length) return { route: plain, detours: none };
  chosen.sort((a, b) => a.at - b.at);
  const route = planRoute(level, exit, chosen);
  // only what the detours added: the plain way out may do some of it anyway
  const before = new Set(plain.legs.map((l) => `${l.action}:${l.entity}`));
  const added = new Set(route.legs.map((l) => `${l.action}:${l.entity}`).filter((k) => !before.has(k)));
  const detours = { ...none };
  for (const c of chosen) if (actionsOf(c.requirement).some((a) => added.has(`${a.action}:${a.entity}`))) detours[c.type]++;
  return { route, detours };
}

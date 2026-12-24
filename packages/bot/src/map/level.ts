/** One map preprocessed: entities, goal graph, movement graph, and the ordered route to an exit. */
import { parseBsp, type BspMap } from '@quake2ts/formats/bsp';
import { MapCollision, type Solid } from './collision.js';
import { playerStart, readEntities, type MapEntity, type Skill } from './entities.js';
import { buildGoalGraph, type ActionKind, type GoalGraph, type Requirement } from './goals.js';
import { buildMovementGraph, type Lift, type MoveEdge, type MovementGraph, type MovementOptions } from './movement.js';
import { shortestPath, type Path, type PathOptions } from './path.js';
import { STAND_MAXS, STAND_MINS } from './walker.js';

export interface Level {
  readonly world: MapCollision;
  readonly entities: readonly MapEntity[];
  readonly goals: GoalGraph;
  readonly movement: MovementGraph;
  /** brush entities that block until opened or destroyed */
  readonly gates: ReadonlySet<number>;
  /** brush entities as drawn (doors shut), for checking the last step to a target */
  readonly blockers: readonly Solid[];
}

export interface LevelOptions extends Pick<MovementOptions, 'spacing' | 'maxNodes'> {
  readonly skill?: Skill;
  readonly spawnpoint?: string;
}

const TRIGGER_SPAWN = 1;
const START_ON = 4;

/** A targeted door that moves vertically and is broad enough to stand in is a lift (demo1's exit). */
function asElevator(e: MapEntity): Omit<Lift, 'gated'> | undefined {
  const angle = Number(e.props['angle'] ?? 0);
  if ((angle !== -1 && angle !== -2) || !e.props['targetname']) return undefined;
  if (e.maxs[0] - e.mins[0] < 64 || e.maxs[1] - e.mins[1] < 64) return undefined;
  const travel = e.maxs[2] - e.mins[2] - Number(e.props['lip'] ?? 8);
  return { entity: e, rest: [0, 0, 0], moved: [0, 0, angle === -1 ? travel : -travel], speed: Number(e.props['speed'] ?? 100) };
}

export function buildLevel(bsp: BspMap | ArrayBuffer, options: LevelOptions = {}): Level {
  const map = bsp instanceof ArrayBuffer ? parseBsp(bsp) : bsp;
  const world = new MapCollision(map);
  const entities = readEntities(map, options.skill);
  const goals = buildGoalGraph(entities);
  const solids: Solid[] = [];
  const gates: Solid[] = [];
  const lifts: Lift[] = [];
  const triggers: Solid[] = [];
  const elevators = new Set<number>();
  const removable = new Set(entities.flatMap((e) => (e.props['killtarget'] ? [e.props['killtarget']] : [])));
  for (const e of entities) {
    if (e.model === undefined) continue;
    if (e.classname.startsWith('trigger_')) triggers.push(world.solid(e));
    switch (e.classname) {
      case 'func_door': {
        const elevator = asElevator(e);
        if (elevator) {
          const gated = goals.requirement(e.id).kind !== 'auto';
          if (gated) elevators.add(e.id);
          lifts.push({ ...elevator, gated });
        } else gates.push(world.solid(e));
        break;
      }
      case 'func_door_rotating':
      case 'func_door_secret':
      case 'func_explosive':
        gates.push(world.solid(e));
        break;
      case 'func_wall':
        if (e.spawnflags & TRIGGER_SPAWN && !(e.spawnflags & START_ON)) break;
        if (removable.has(e.props['targetname'] ?? '') || e.spawnflags & TRIGGER_SPAWN) gates.push(world.solid(e));
        else solids.push(world.solid(e));
        break;
      case 'func_button':
      case 'func_rotating':
        solids.push(world.solid(e));
        break;
      case 'func_plat': {
        // drawn raised; it waits at the bottom (SP_func_plat)
        const travel = Number(e.props['height'] ?? 0) || e.maxs[2] - e.mins[2] - Number(e.props['lip'] ?? 8);
        lifts.push({ entity: e, rest: [0, 0, -travel], moved: [0, 0, 0], speed: 200, gated: false });
        break;
      }
    }
  }
  const movement = buildMovementGraph(world, playerStart(entities, options.spawnpoint).position, {
    spacing: options.spacing, maxNodes: options.maxNodes, solids, gates, lifts, triggers,
  });
  return { world, entities, goals, movement, blockers: [...solids, ...gates], gates: new Set([...gates.map((g) => g.entity), ...elevators]) };
}

/** The nodes from which the player can do `action` to `entity`. */
export function actionNodes(level: Level, entityId: number, action: ActionKind): Set<number> {
  const e = level.goals.entities.get(entityId)!;
  const found = new Set<number>();
  if (action === 'shoot' || action === 'kill') {
    const zero = { x: 0, y: 0, z: 0 };
    const to = { x: e.position[0], y: e.position[1], z: e.position[2] };
    const radius = e.model === undefined ? 1 : Math.max(e.maxs[0] - e.mins[0], e.maxs[1] - e.mins[1], e.maxs[2] - e.mins[2]) / 2 + 4;
    for (const n of level.movement.nodes) {
      const [x, y, z] = n.position;
      const eye = { x, y, z: z + (n.crouched ? -2 : 22) };
      if (Math.hypot(to.x - x, to.y - y, to.z - eye.z) > 512) continue;
      const t = level.world.trace(eye, zero, zero, to);
      // clear up to the thing itself
      if (t.fraction === 1 || Math.hypot(t.endpos.x - to.x, t.endpos.y - to.y, t.endpos.z - to.z) <= radius) found.add(n.id);
    }
    return found;
  }

  const item = action === 'pickup';
  // a button stops the player a fraction short of it, so touching is "within a unit"; an item's box is 30 wide
  const reach = item ? 15 : 1;
  // items drop to the floor under their origin
  const low = item ? e.mins[2] - 128 : e.mins[2] - reach;
  const trigger = e.model !== undefined && e.classname.startsWith('trigger_') ? level.world.solid(e) : undefined;
  const overlaps = (p: { x: number; y: number; z: number }, height: number): boolean => {
    if (p.x + STAND_MAXS.x + reach < e.mins[0] || p.x + STAND_MINS.x - reach > e.maxs[0]) return false;
    if (p.y + STAND_MAXS.y + reach < e.mins[1] || p.y + STAND_MINS.y - reach > e.maxs[1]) return false;
    if (p.z + height < low || p.z + STAND_MINS.z - reach > e.maxs[2]) return false;
    return !trigger || level.world.traceSolid(trigger, p, STAND_MINS, { x: 16, y: 16, z: height }, p, 0xffffffff).startsolid;
  };
  // the grid may stop short of the thing, so allow walking the last step straight at it
  const clamp = (v: number, axis: number) => Math.min(Math.max(v, e.mins[axis]!), e.maxs[axis]!);
  for (const n of level.movement.nodes) {
    const [x, y, z] = n.position;
    const at = { x, y, z };
    const height = n.crouched ? 4 : STAND_MAXS.z;
    if (overlaps(at, height)) {
      found.add(n.id);
      continue;
    }
    const dx = clamp(x, 0) - x;
    const dy = clamp(y, 1) - y;
    const distance = Math.hypot(dx, dy);
    if (distance < 1 || distance > 48) continue;
    const step = Math.min(32, distance) / distance;
    const end = { x: x + dx * step, y: y + dy * step, z };
    const hit = level.world.trace(at, STAND_MINS, { x: 16, y: 16, z: height }, end, level.blockers);
    if (!hit.startsolid && overlaps(hit.endpos, height)) found.add(n.id);
  }
  return found;
}

export interface RouteLeg {
  readonly action: ActionKind;
  readonly entity: number;
  readonly path: Path;
  /** gates this action opened */
  readonly opens: readonly number[];
}

export interface Route {
  readonly reached: boolean;
  readonly legs: readonly RouteLeg[];
  /** travel time only: no fighting, no waiting for doors */
  readonly seconds: number;
  /** why the route stops, when it does */
  readonly blocked?: string;
}

const key = (action: ActionKind, entity: number) => `${action}:${entity}`;

function satisfied(r: Requirement, done: ReadonlySet<string>): boolean {
  if (r.kind === 'auto') return true;
  if (r.kind === 'external') return false;
  if (r.kind === 'action') return done.has(key(r.action, r.entity));
  return r.kind === 'all' ? r.of.every((c) => satisfied(c, done)) : r.of.some((c) => satisfied(c, done));
}

/** The actions still needed, taking the first alternative of each "any" that can be done in this level. */
function pending(r: Requirement, done: ReadonlySet<string>): { action: ActionKind; entity: number }[] | undefined {
  if (satisfied(r, done)) return [];
  if (r.kind === 'action') return [r];
  if (r.kind === 'all') {
    const parts = r.of.map((c) => pending(c, done));
    return parts.every((p) => p !== undefined) ? parts.flatMap((p) => p!) : undefined;
  }
  if (r.kind === 'any') {
    for (const c of r.of) {
      const p = pending(c, done);
      if (p) return p;
    }
  }
  return undefined;
}

/**
 * Route from the start to an exit: walk towards it, and for the first closed gate on the way do
 * what opens that gate first (which may itself lie behind another gate).
 */
export function planRoute(level: Level, exit: number): Route {
  const { goals, movement } = level;
  const done = new Set<string>();
  const open = new Set<number>();
  const legs: RouteLeg[] = [];
  let at = movement.start;
  const refresh = (): number[] => {
    const opened: number[] = [];
    for (const gate of level.gates) {
      const r = goals.requirement(gate);
      // a gate that opens by itself is open; one that is shot opens once shot
      if (!open.has(gate) && satisfied(r, done)) {
        open.add(gate);
        opened.push(gate);
      }
    }
    return opened;
  };
  refresh();
  const describe = (id: number) => {
    const e = goals.entities.get(id)!;
    return `${e.classname} #${id}${e.props['targetname'] ? ` (${e.props['targetname']})` : ''} at ${e.position.map(Math.round).join(' ')}`;
  };
  const stop = (blocked: string): Route => ({ reached: false, legs, blocked, seconds: legs.reduce((s, l) => s + l.path.seconds, 0) });

  /** go and do one action, opening whatever is in the way first; returns why it cannot */
  const attempt = (action: ActionKind, entity: number, trying: ReadonlySet<string>): string | undefined => {
    if (done.has(key(action, entity))) return undefined;
    if (trying.has(key(action, entity))) return `circular: ${describe(entity)} lies behind what it opens`;
    trying = new Set(trying).add(key(action, entity));
    const direct = actionNodes(level, entity, action);
    // a trigger can also be fired by passing through it, mid-fall or mid-swim
    const passing = action === 'touch' ? movement.edges.filter((e) => e.touches.includes(entity) && !direct.has(e.from)) : [];
    if (!direct.size && !passing.length) return `no graph node can ${action} ${describe(entity)}`;
    /** the way there, ending with the passing edge when that is how the trigger is fired */
    const search = (options: PathOptions): Path | undefined => {
      const usable = new Map<number, MoveEdge>();
      for (const e of passing) if (options.closedPenalty !== undefined || e.gates.every((g) => open.has(g))) usable.set(e.from, e);
      const path = shortestPath(movement, at, new Set([...direct, ...usable.keys()]), options);
      const last = path?.nodes[path.nodes.length - 1];
      if (!path || last === undefined || direct.has(last)) return path;
      const edge = usable.get(last)!;
      return { nodes: [...path.nodes, edge.to], edges: [...path.edges, edge], seconds: path.seconds + edge.cost };
    };
    for (;;) {
      const path = search({ open });
      if (path) {
        done.add(key(action, entity));
        at = path.nodes[path.nodes.length - 1]!;
        legs.push({ action, entity, path, opens: refresh() });
        return undefined;
      }
      const through = search({ open, closedPenalty: 1000 });
      const gate = through?.edges.flatMap((e) => e.gates).find((g) => !open.has(g));
      if (gate === undefined) return nearest(new Set([...direct, ...passing.map((e) => e.from)]), entity, action);
      const need = pending(goals.requirement(gate), done);
      if (!need || !need.length) return `${describe(gate)} is shut and cannot be opened in this level`;
      for (const n of need) {
        const why = attempt(n.action, n.entity, trying);
        if (why) return `behind ${describe(gate)}: ${why}`;
      }
      if (!open.has(gate)) return `${describe(gate)} stayed shut`;
    }
  };

  /** where the flood got closest to an unreachable target */
  const nearest = (targets: ReadonlySet<number>, entity: number, action: ActionKind): string => {
    const [tx, ty, tz] = goals.entities.get(entity)!.position;
    const seen = new Set([at]);
    const stack = [at];
    let best = at;
    let bestDistance = Infinity;
    while (stack.length) {
      const id = stack.pop()!;
      const [x, y, z] = movement.nodes[id]!.position;
      const d = Math.hypot(x - tx, y - ty, z - tz);
      if (d < bestDistance) [best, bestDistance] = [id, d];
      for (const e of movement.out[id]!) {
        if (!seen.has(e.to) && e.gates.every((g) => open.has(g))) {
          seen.add(e.to);
          stack.push(e.to);
        }
      }
    }
    return `no way to ${action} ${describe(entity)} (${targets.size} nodes): got no closer than ${Math.round(bestDistance)} units, at ${movement.nodes[best]!.position.map(Math.round).join(' ')}`;
  };

  const need = pending(goals.requirement(exit), done);
  if (!need) return stop(`${describe(exit)} cannot be fired from inside this level`);
  for (const n of need) {
    const why = attempt(n.action, n.entity, new Set());
    if (why) return stop(why);
  }
  return { reached: true, legs, seconds: legs.reduce((s, l) => s + l.path.seconds, 0) };
}

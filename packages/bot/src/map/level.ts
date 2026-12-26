/** One map preprocessed: entities, goal graph, movement graph, and the ordered route to an exit. */
import { parseBsp, type BspMap } from '@quake2ts/formats/bsp';
import { MapCollision, type Solid } from './collision.js';
import { playerStart, readEntities, type MapEntity, type Point, type Skill } from './entities.js';
import { buildGoalGraph, type ActionKind, type GoalGraph, type Requirement } from './goals.js';
import { buildMovementGraph, type Lift, type MoveEdge, type MoveNode, type MovementGraph, type MovementOptions } from './movement.js';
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

export interface LevelOptions extends Pick<MovementOptions, 'spacing' | 'maxNodes' | 'extraStarts'> {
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
    spacing: options.spacing, maxNodes: options.maxNodes, extraStarts: options.extraStarts, solids, gates, lifts, triggers,
  });
  return { world, entities, goals, movement, blockers: [...solids, ...gates], gates: new Set([...gates.map((g) => g.entity), ...elevators]) };
}

/** The brush entity, still shut, between a node's eye and the thing to be shot. */
function sightBlocker(level: Level, node: MoveNode, entityId: number, open: ReadonlySet<number>): number | undefined {
  const [x, y, z] = node.position;
  const [tx, ty, tz] = level.goals.entities.get(entityId)!.position;
  const zero = { x: 0, y: 0, z: 0 };
  const shut = level.blockers.filter((s) => s.entity !== entityId && !open.has(s.entity));
  return level.world.trace({ x, y, z: z + (node.crouched ? -2 : 22) }, zero, zero, { x: tx, y: ty, z: tz }, shut).entity;
}

/** Where a dropped item comes to rest (droptofloor: a 30 unit box, at most 128 units down). */
function restingPosition(level: Level, e: MapEntity): Point {
  const [x, y, z] = e.position;
  const t = level.world.trace({ x, y, z }, { x: -15, y: -15, z: -15 }, { x: 15, y: 15, z: 15 }, { x, y, z: z - 128 }, level.blockers);
  return t.startsolid ? e.position : [t.endpos.x, t.endpos.y, t.endpos.z];
}

/** The nodes from which the player can do `action` to `entity`, with the gates in `open` out of the way. */
export function actionNodes(level: Level, entityId: number, action: ActionKind, open: ReadonlySet<number> = new Set()): Set<number> {
  const e = level.goals.entities.get(entityId)!;
  const found = new Set<number>();
  if (action === 'shoot' || action === 'kill') {
    const zero = { x: 0, y: 0, z: 0 };
    const to = { x: e.position[0], y: e.position[1], z: e.position[2] };
    const radius = e.model === undefined ? 1 : Math.max(e.maxs[0] - e.mins[0], e.maxs[1] - e.mins[1], e.maxs[2] - e.mins[2]) / 2 + 4;
    // a fight is stood through, so not from a ladder, a ledge's foot or in the water
    const awkward = new Set<number>();
    if (action === 'kill') {
      for (const edge of level.movement.edges) if (edge.kind !== 'walk') awkward.add(edge.from).add(edge.to);
    }
    for (const n of level.movement.nodes) {
      if (awkward.has(n.id)) continue;
      const [x, y, z] = n.position;
      const eye = { x, y, z: z + (n.crouched ? -2 : 22) };
      if (Math.hypot(to.x - x, to.y - y, to.z - eye.z) > 512) continue;
      const t = level.world.trace(eye, zero, zero, to);
      // clear up to the thing itself
      const clear = t.fraction === 1 || Math.hypot(t.endpos.x - to.x, t.endpos.y - to.y, t.endpos.z - to.z) <= radius;
      if (clear && sightBlocker(level, n, entityId, open) === undefined) found.add(n.id);
    }
    return found;
  }

  const item = action === 'pickup';
  // a button stops the player a fraction short of it, so touching is "within a unit"
  const reach = item ? 0 : 1;
  const rest = item ? restingPosition(level, e) : undefined;
  const mins: Point = rest ? [rest[0] - 15, rest[1] - 15, rest[2] - 15] : e.mins;
  const maxs: Point = rest ? [rest[0] + 15, rest[1] + 15, rest[2] + 15] : e.maxs;
  const trigger = e.model !== undefined && e.classname.startsWith('trigger_') ? level.world.solid(e) : undefined;
  const overlaps = (p: { x: number; y: number; z: number }, height: number): boolean => {
    if (p.x + STAND_MAXS.x + reach < mins[0] || p.x + STAND_MINS.x - reach > maxs[0]) return false;
    if (p.y + STAND_MAXS.y + reach < mins[1] || p.y + STAND_MINS.y - reach > maxs[1]) return false;
    if (p.z + height < mins[2] - reach || p.z + STAND_MINS.z - reach > maxs[2]) return false;
    return !trigger || level.world.traceSolid(trigger, p, STAND_MINS, { x: 16, y: 16, z: height }, p, 0xffffffff).startsolid;
  };
  // the grid may stop short of the thing, so allow walking the last step straight at it
  const clamp = (v: number, axis: number) => Math.min(Math.max(v, mins[axis]!), maxs[axis]!);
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
  /** an extra the route does not need: the follower may give up on it */
  readonly optional?: boolean;
  /** for a leg added by an extra, the entity that extra was for */
  readonly detour?: number;
}

/** Something to do on the way that the exit does not need. */
export interface Extra {
  readonly requirement: Requirement;
  /** done on the way to this route leg */
  readonly before: { readonly action: ActionKind; readonly entity: number };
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

/** Whether this level holds everything `r` needs, reachable or not. */
function possible(r: Requirement, done: ReadonlySet<string>): boolean {
  if (satisfied(r, done)) return true;
  if (r.kind === 'action') return true;
  if (r.kind === 'all') return r.of.every((c) => possible(c, done));
  return r.kind === 'any' && r.of.some((c) => possible(c, done));
}

/**
 * Route from the start to an exit: walk towards it, and for the first closed gate on the way do
 * what opens that gate first (which may itself lie behind another gate).
 */
export function planRoute(level: Level, exit: number, extras: readonly Extra[] = []): Route {
  const pending = new Map<string, Requirement[]>();
  for (const e of extras) {
    const k = key(e.before.action, e.before.entity);
    pending.set(k, [...(pending.get(k) ?? []), e.requirement]);
  }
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

  /** remembers where the route is, and returns how to go back there */
  const mark = () => {
    const before = { at, legs: legs.length, done: [...done], open: [...open], pending: [...pending] };
    return () => {
      at = before.at;
      legs.length = before.legs;
      done.clear();
      open.clear();
      for (const d of before.done) done.add(d);
      for (const g of before.open) open.add(g);
      pending.clear();
      for (const [k, due] of before.pending) pending.set(k, due);
    };
  };

  // inside a detour nothing is shot, so an alternative that needs it is passed over for the next
  let detouring = 0;
  const shoots = (from: number) => legs.slice(from).some((l) => l.action === 'shoot');

  /** the extras due on the way to this leg, leaving out any that cannot be done (or need shooting) */
  const detour = (k: string, trying: ReadonlySet<string>): void => {
    const due = pending.get(k);
    if (!due) return;
    pending.delete(k);
    for (const r of due) {
      if (satisfied(r, done) || !possible(r, done)) continue;
      const restore = mark();
      const from = legs.length;
      detouring++;
      const why = satisfy(r, trying);
      detouring--;
      if (why || shoots(from)) restore();
      else if (legs.length > from) {
        const goal = legs[legs.length - 1]!.entity;
        for (let i = from; i < legs.length; i++) legs[i] = { ...legs[i]!, detour: legs[i]!.detour ?? goal };
        legs[legs.length - 1] = { ...legs[legs.length - 1]!, optional: true };
      }
    }
  };

  /** meet a requirement, trying each alternative in turn; returns why none could be */
  const satisfy = (r: Requirement, trying: ReadonlySet<string>): string | undefined => {
    if (satisfied(r, done)) return undefined;
    if (r.kind === 'action') return attempt(r.action, r.entity, trying);
    if (r.kind === 'all') {
      for (const c of r.of) {
        const why = satisfy(c, trying);
        if (why) return why;
      }
      return undefined;
    }
    let first: string | undefined;
    for (const c of r.kind === 'any' ? r.of : []) {
      if (!possible(c, done)) continue;
      const restore = mark();
      const from = legs.length;
      const why = satisfy(c, trying) ?? (detouring && shoots(from) ? 'needs shooting' : undefined);
      if (!why) return undefined;
      // report why the preferred alternative failed
      if (first === undefined) first = why;
      restore();
    }
    return first ?? 'nothing in this level can do it';
  };

  /** go and do one action, opening whatever is in the way first; returns why it cannot */
  const attempt = (action: ActionKind, entity: number, trying: ReadonlySet<string>): string | undefined => {
    if (done.has(key(action, entity))) return undefined;
    if (trying.has(key(action, entity))) return `circular: ${describe(entity)} lies behind what it opens`;
    trying = new Set(trying).add(key(action, entity));
    detour(key(action, entity), trying);
    if (done.has(key(action, entity))) return undefined;
    const shooting = action === 'shoot' || action === 'kill';
    for (;;) {
      // what can be seen changes as gates open
      const direct = actionNodes(level, entity, action, open);
      // a trigger can also be fired by passing through it, mid-fall or mid-swim
      const passing = action === 'touch' ? movement.edges.filter((e) => e.touches.includes(entity) && !direct.has(e.from)) : [];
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
      const path = search({ open });
      if (path) {
        done.add(key(action, entity));
        at = path.nodes[path.nodes.length - 1]!;
        legs.push({ action, entity, path, opens: refresh() });
        return undefined;
      }
      let gate = search({ open, closedPenalty: 1000 })?.edges.flatMap((e) => e.gates).find((g) => !open.has(g));
      if (gate === undefined && shooting) {
        // nowhere sees it yet: open what is in the way of the nearest place that otherwise would
        const hidden = shortestPath(movement, at, actionNodes(level, entity, action, level.gates), { open });
        if (hidden) gate = sightBlocker(level, movement.nodes[hidden.nodes[hidden.nodes.length - 1]!]!, entity, open);
      }
      if (gate === undefined || !level.gates.has(gate)) {
        if (!direct.size && !passing.length) return `no graph node can ${action} ${describe(entity)}`;
        return nearest(new Set([...direct, ...passing.map((e) => e.from)]), entity, action);
      }
      const need = goals.requirement(gate);
      if (satisfied(need, done) || !possible(need, done)) return `${describe(gate)} is shut and cannot be opened in this level`;
      const why = satisfy(need, trying);
      if (why) return `behind ${describe(gate)}: ${why}`;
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

  const need = goals.requirement(exit);
  if (!possible(need, done)) return stop(`${describe(exit)} cannot be fired from inside this level`);
  const why = satisfy(need, new Set());
  if (why) return stop(why);
  return { reached: true, legs, seconds: legs.reduce((s, l) => s + l.path.seconds, 0) };
}

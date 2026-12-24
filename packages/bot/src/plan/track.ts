/**
 * A planned route as one line to follow: the nodes of every leg in order, how each step is
 * travelled, and what has to be done to the entity at each leg's end.
 */
import { timeToGoalField, type ActionKind, type EdgeKind, type Level, type MovementGraph, type Route } from '../map/index.js';

export interface TrackPoint {
  readonly position: readonly [number, number, number];
  readonly crouched: boolean;
  /** How the step into this point is travelled ('walk' for the first). */
  readonly kind: EdgeKind;
  /** Units travelled along the track up to here. */
  readonly length: number;
}

export interface TrackLeg {
  readonly action: ActionKind;
  readonly entity: number;
  readonly classname: string;
  /** "*N" of the brush entity, if it is one. */
  readonly model?: string;
  /** Centre of the entity: where to walk (or shoot) once the leg's last node is reached. */
  readonly target: readonly [number, number, number];
  /** An extra: given up on if it cannot be done. */
  readonly optional?: boolean;
  /** The extra this leg is part of, by the entity it was for. */
  readonly detour?: number;
  /** For a kill leg, the game's entity number of the monster (set by bindTargets). */
  readonly gameIndex?: number;
  /** Index of the leg's last point. */
  readonly end: number;
}

export interface Track {
  readonly points: readonly TrackPoint[];
  readonly legs: readonly TrackLeg[];
  readonly length: number;
  /** The next step of a way over the level from `from` to `to`, for when the line cannot be walked back to or left. */
  readonly toward?: (from: Position, to: Position) => Omit<TrackPoint, 'length'> | undefined;
}

type Position = readonly [number, number, number];

/** Steps down the time-to-goal field of the node nearest `to`; both lookups are remembered. */
function wayfinder(movement: MovementGraph): NonNullable<Track['toward']> {
  const CELL = 64;
  const cells = new Map<string, number[]>();
  for (const n of movement.nodes) {
    const k = `${Math.floor(n.position[0] / CELL)},${Math.floor(n.position[1] / CELL)}`;
    const cell = cells.get(k);
    if (cell) cell.push(n.id);
    else cells.set(k, [n.id]);
  }
  const nearest = (p: Position): number | undefined => {
    let best: number | undefined;
    let distance = Infinity;
    for (let x = -1; x <= 1; x++) {
      for (let y = -1; y <= 1; y++) {
        for (const id of cells.get(`${Math.floor(p[0] / CELL) + x},${Math.floor(p[1] / CELL) + y}`) ?? []) {
          const q = movement.nodes[id]!.position;
          // height counts for more: the floor above is not near
          const d = Math.hypot(q[0] - p[0], q[1] - p[1], 3 * (q[2] - p[2]));
          if (d < distance) [best, distance] = [id, d];
        }
      }
    }
    return best;
  };
  const fields = new Map<number, Float64Array>();
  return (from, to) => {
    const a = nearest(from);
    const b = nearest(to);
    if (a === undefined || b === undefined || a === b) return undefined;
    let field = fields.get(b);
    if (!field) {
      if (fields.size >= 256) fields.delete(fields.keys().next().value!);
      fields.set(b, (field = timeToGoalField(movement, new Set([b]), { open: 'all' })));
    }
    let next: { to: number; kind: EdgeKind; cost: number } | undefined;
    for (const e of movement.out[a]!) {
      const cost = e.cost + field[e.to]!;
      if (cost < (next?.cost ?? Infinity)) next = { to: e.to, kind: e.kind, cost };
    }
    if (!next) return undefined;
    const { position, crouched } = movement.nodes[next.to]!;
    return { position, crouched, kind: next.kind };
  };
}

export function buildTrack(level: Level, route: Route): Track {
  const nodes = level.movement.nodes;
  const points: TrackPoint[] = [];
  const legs: TrackLeg[] = [];
  let length = 0;
  const push = (id: number, kind: EdgeKind) => {
    const { position, crouched } = nodes[id]!;
    const last = points[points.length - 1];
    if (last) length += Math.hypot(...position.map((v, k) => v - last.position[k]!));
    points.push({ position, crouched, kind, length });
  };
  for (const leg of route.legs) {
    if (!points.length) push(leg.path.nodes[0]!, 'walk');
    for (const edge of leg.path.edges) push(edge.to, edge.kind);
    const e = level.goals.entities.get(leg.entity)!;
    const centre = e.model === undefined ? e.position : ([0, 1, 2].map((k) => (e.mins[k]! + e.maxs[k]!) / 2) as [number, number, number]);
    legs.push({
      action: leg.action,
      entity: leg.entity,
      classname: e.classname,
      model: e.model === undefined ? undefined : `*${e.model}`,
      target: centre,
      optional: leg.optional,
      detour: leg.detour,
      end: points.length - 1,
    });
  }
  return { points, legs, length, toward: wayfinder(level.movement) };
}

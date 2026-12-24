/**
 * A planned route as one line to follow: the nodes of every leg in order, how each step is
 * travelled, and what has to be done to the entity at each leg's end.
 */
import type { ActionKind, EdgeKind, Level, Route } from '../map/index.js';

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
  /** For a kill leg, the game's entity number of the monster (set by bindTargets). */
  readonly gameIndex?: number;
  /** Index of the leg's last point. */
  readonly end: number;
}

export interface Track {
  readonly points: readonly TrackPoint[];
  readonly legs: readonly TrackLeg[];
  readonly length: number;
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
      end: points.length - 1,
    });
  }
  return { points, legs, length };
}

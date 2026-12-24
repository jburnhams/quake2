/**
 * A whole plan for a set of weights: route with its detours, then search. A detour the follower
 * cannot manage (a swim it fumbles, a ledge it falls off) is dropped and the run planned again,
 * ending with the plain route, so asking for more never gets less than the way out.
 */
import type { Level } from '../map/index.js';
import type { BotSim } from '../sim/index.js';
import { DEFAULT_WEIGHTS, planObjectiveRoute, type ObjectiveRoute, type Weights } from './objectives.js';
import { searchRoute, type MapPoint, type SearchOptions, type SearchProgress, type SearchResult } from './search.js';
import { buildTrack } from './track.js';

export interface PlanRunOptions extends Omit<SearchOptions, 'onProgress' | 'weights'> {
  readonly weights?: Weights;
  /** Goes at the route with detours before falling back to the plain one (default 3). */
  readonly detourAttempts?: number;
  readonly onProgress?: (p: SearchProgress & { readonly attempt: number }) => void;
  /** Called with each route before it is searched, in map x and y. */
  readonly onRoute?: (points: readonly MapPoint[]) => void;
}

export interface PlanRun {
  readonly sim: BotSim;
  readonly result: SearchResult;
  readonly detours: ObjectiveRoute['detours'];
  /** Detours given up on. */
  readonly dropped: number;
}

export function planRun(level: Level, createSim: () => BotSim, options: PlanRunOptions = {}): PlanRun {
  const { weights = DEFAULT_WEIGHTS, detourAttempts = 3, onProgress, onRoute, ...search } = options;
  const exit = level.goals.exits[0];
  if (!exit) throw new Error('This map has no way out to plan for');
  const exclude = new Set<number>();
  for (let attempt = 1; ; attempt++) {
    const last = attempt > detourAttempts;
    const { route, detours } = planObjectiveRoute(level, exit.id, last ? DEFAULT_WEIGHTS : weights, exclude);
    if (!route.legs.length) throw new Error(`No route to the exit: ${route.blocked}`);
    const track = buildTrack(level, route);
    const optional = track.legs.some((l) => l.optional);
    onRoute?.(track.points.map((p) => [p.position[0], p.position[1]] as const));
    const sim = createSim();
    const result = searchRoute(sim, track, {
      ...search,
      weights,
      maxBacktracks: optional ? 8 : search.maxBacktracks,
      onProgress: onProgress && ((p) => onProgress({ ...p, attempt })),
    });
    if (result.finished || !optional) return { sim, result, detours, dropped: exclude.size };
    // the extra it was on, else the last one before it
    const stalled = track.legs[result.legsDone];
    const failed = stalled?.detour !== undefined ? stalled : track.legs.slice(0, result.legsDone + 1).findLast((l) => l.optional) ?? track.legs.find((l) => l.optional)!;
    exclude.add(failed.detour ?? failed.entity);
    search.log?.(`gave up on the detour for #${failed.detour ?? failed.entity}, stuck at ${failed.classname}`);
  }
}

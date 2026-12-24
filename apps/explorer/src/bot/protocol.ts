// What the bot page and its planning worker say to each other.
import type { MapPoint, PlanRun, SearchProgress, Weights } from '@quake2ts/bot/plan';

export interface PlanRequest {
  readonly map: string;
  readonly bsp: ArrayBuffer;
  readonly weights: Weights;
}

export type PlanProgress = SearchProgress & { readonly attempt: number };

export interface PlanDone {
  readonly result: PlanRun['result'];
  readonly detours: PlanRun['detours'];
  readonly dropped: number;
  /** The run as `.q2rep` text. */
  readonly replay: string;
}

export type PlanMessage =
  | { readonly type: 'route'; readonly points: readonly MapPoint[] }
  | { readonly type: 'progress'; readonly progress: PlanProgress }
  | ({ readonly type: 'done' } & PlanDone)
  | { readonly type: 'failed'; readonly message: string };

// "Where has it got to?" The route from above, the way the bot has taken along it so far and the
// monsters still alive. The search goes back and tries again, so the trail is cut back with it.
import { format } from 'strata-react';
import type { MapPoint } from '@quake2ts/bot/plan';
import type { PlanProgress } from './protocol';

export interface Drawing {
  readonly route: readonly MapPoint[];
  readonly trail: readonly { readonly at: MapPoint; readonly time: number }[];
  readonly alive?: readonly MapPoint[];
}

export function extend(drawing: Drawing, progress: PlanProgress): Drawing {
  const trail = drawing.trail.filter((p) => p.time < progress.gameSeconds);
  return { ...drawing, trail: [...trail, { at: progress.position, time: progress.gameSeconds }], alive: progress.alive };
}

// Quake's y grows upwards, SVG's downwards
const points = (list: readonly MapPoint[]) => list.map(([x, y]) => `${x},${-y}`).join(' ');

export function PlanMap({ drawing }: { drawing: Drawing }) {
  const { route, trail, alive = [] } = drawing;
  // everything drawn, not the route alone: monsters wait in rooms it never enters
  const shown = [...route, ...trail.map((p) => p.at), ...alive];
  const xs = shown.map((p) => p[0]);
  const ys = shown.map((p) => -p[1]);
  const size = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), 1);
  const pad = size * 0.08;
  const viewBox = [Math.min(...xs) - pad, Math.min(...ys) - pad, Math.max(...xs) - Math.min(...xs) + 2 * pad, Math.max(...ys) - Math.min(...ys) + 2 * pad].join(' ');
  const r = size / 70;
  const bot = trail.at(-1)?.at ?? route[0];
  const line = { fill: 'none', stroke: 'currentColor', vectorEffect: 'non-scaling-stroke' } as const;
  return (
    <figure className="grid gap-2">
      <svg viewBox={viewBox} className="max-h-96 w-full" role="img" aria-label={`Map from above: the route, the bot's path so far and ${format.count(alive.length, 'monster')} alive`}>
        <polyline points={points(route)} {...line} strokeWidth={1} strokeDasharray="3 3" className="text-muted-foreground" />
        <polyline points={points(trail.map((p) => p.at))} {...line} strokeWidth={2} strokeLinejoin="round" className="text-primary" />
        {alive.map(([x, y], i) => (
          <circle key={i} cx={x} cy={-y} r={r} fill="currentColor" className="text-destructive" />
        ))}
        {bot ? <circle cx={bot[0]} cy={-bot[1]} r={r * 1.5} fill="currentColor" className="text-primary" /> : null}
      </svg>
      <figcaption className="type-caption text-muted-foreground">Dashed: the planned route. Line: where the bot has been. Red dots: monsters still alive.</figcaption>
    </figure>
  );
}

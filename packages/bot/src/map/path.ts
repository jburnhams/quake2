/** Shortest paths over the movement graph. */
import { MinHeap } from './heap.js';
import type { MoveEdge, MovementGraph } from './movement.js';

export interface PathOptions {
  /** gates already out of the way; edges through any other are not used */
  readonly open?: ReadonlySet<number> | 'all';
  /** instead of refusing a closed gate, charge this many seconds per closed gate on an edge */
  readonly closedPenalty?: number;
}

export interface Path {
  readonly nodes: readonly number[];
  readonly edges: readonly MoveEdge[];
  readonly seconds: number;
}

function edgeCost(e: MoveEdge, o: PathOptions): number {
  if (o.open === 'all' || !e.gates.length) return e.cost;
  let closed = 0;
  for (const g of e.gates) if (!o.open?.has(g)) closed++;
  if (!closed) return e.cost;
  return o.closedPenalty === undefined ? Infinity : e.cost + closed * o.closedPenalty;
}

/** Dijkstra from `from` until the nearest of `targets`; undefined if none can be reached. */
export function shortestPath(graph: MovementGraph, from: number, targets: ReadonlySet<number>, options: PathOptions = {}): Path | undefined {
  const dist = new Float64Array(graph.nodes.length).fill(Infinity);
  const via: (MoveEdge | undefined)[] = [];
  const heap = new MinHeap();
  dist[from] = 0;
  heap.push(0, from);
  while (heap.size) {
    const [d, at] = heap.pop();
    if (d > dist[at]!) continue;
    if (targets.has(at)) {
      const edges: MoveEdge[] = [];
      for (let n = at; n !== from; n = via[n]!.from) edges.push(via[n]!);
      edges.reverse();
      return { nodes: [from, ...edges.map((e) => e.to)], edges, seconds: edges.reduce((s, e) => s + e.cost, 0) };
    }
    for (const e of graph.out[at]!) {
      const next = d + edgeCost(e, options);
      if (next < dist[e.to]!) {
        dist[e.to] = next;
        via[e.to] = e;
        heap.push(next, e.to);
      }
    }
  }
  return undefined;
}

/** Seconds from every node to the nearest of `targets` (Infinity where there is no way). */
export function timeToGoalField(graph: MovementGraph, targets: ReadonlySet<number>, options: PathOptions = {}): Float64Array {
  const into: MoveEdge[][] = graph.nodes.map(() => []);
  for (const e of graph.edges) into[e.to]!.push(e);
  const dist = new Float64Array(graph.nodes.length).fill(Infinity);
  const heap = new MinHeap();
  for (const t of targets) {
    dist[t] = 0;
    heap.push(0, t);
  }
  while (heap.size) {
    const [d, at] = heap.pop();
    if (d > dist[at]!) continue;
    for (const e of into[at]!) {
      const next = d + edgeCost(e, options);
      if (next < dist[e.from]!) {
        dist[e.from] = next;
        heap.push(next, e.from);
      }
    }
  }
  return dist;
}

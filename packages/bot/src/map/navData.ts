/** The part of a movement graph a monster can use (game/src/ai/navGraph.ts): walking, drops and jumps. */
import { NAV_DROP, NAV_JUMP, NAV_WALK, type NavData } from '@quake2ts/game';
import type { MovementGraph } from './movement.js';

const KINDS: Partial<Record<string, number>> = { walk: NAV_WALK, drop: NAV_DROP, jump: NAV_JUMP };

export function toNavData(graph: MovementGraph): NavData {
  const kept = new Map<number, number>();
  const nodes: number[] = [];
  for (const n of graph.nodes) {
    // monsters neither duck nor swim their way
    if (n.crouched || n.water) continue;
    kept.set(n.id, kept.size);
    nodes.push(...n.position.map((v) => Math.round(v)));
  }
  const edges: number[] = [];
  for (const e of graph.edges) {
    const from = kept.get(e.from);
    const to = kept.get(e.to);
    let kind = KINDS[e.kind];
    // a fall a monster's own step takes it down is just walking to it
    if (kind === NAV_DROP && graph.nodes[e.from]!.position[2] - graph.nodes[e.to]!.position[2] <= 18) kind = NAV_WALK;
    if (from !== undefined && to !== undefined && kind !== undefined) edges.push(from, to, kind);
  }
  return { nodes, edges };
}

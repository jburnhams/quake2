import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PakArchive } from '@quake2ts/formats';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  actionNodes, buildLevel, planRoute, shortestPath, timeToGoalField, type Level, type Route,
} from '../src/map/index.js';

const pakPath = resolve(import.meta.dirname, '../../../.paks/baseq2/pak0.pak');

describe.skipIf(!existsSync(pakPath))('map preprocessing on the demo maps', () => {
  const levels = new Map<string, { level: Level; routes: { exit: string; route: Route }[] }>();

  beforeAll(() => {
    const file = readFileSync(pakPath);
    const pak = PakArchive.fromArrayBuffer('pak0.pak', file.buffer.slice(file.byteOffset, file.byteOffset + file.byteLength));
    for (const [name, spawnpoint] of [['demo1', undefined], ['demo2', 'base1'], ['demo3', 'base2a']] as const) {
      const bytes = pak.readFile(`maps/${name}.bsp`);
      const level = buildLevel(bytes.slice().buffer, { spawnpoint });
      const routes = level.goals.exits.map((e) => ({ exit: e.props['map']!, route: planRoute(level, e.id) }));
      levels.set(name, { level, routes });
      const { nodes, edges, buildMs, truncated } = level.movement;
      const kinds: Record<string, number> = {};
      for (const e of edges) kinds[e.kind] = (kinds[e.kind] ?? 0) + 1;
      console.log(`${name}: ${nodes.length} nodes, ${edges.length} edges ${JSON.stringify(kinds)}, ${(buildMs / 1000).toFixed(1)}s${truncated ? ' TRUNCATED' : ''}`);
      for (const { exit, route } of routes) {
        console.log(`  -> ${exit}: ${route.reached ? 'reached' : 'BLOCKED'} ${route.seconds.toFixed(1)}s ${route.legs.map((l) => `${l.action}#${l.entity}(${l.path.seconds.toFixed(1)}s)`).join(' ')}${route.blocked ? ` :: ${route.blocked}` : ''}`);
      }
    }
  }, 900_000);

  it('reads the demo1 goal chain', () => {
    const { goals } = levels.get('demo1')!.level;
    const [exit] = goals.exits;
    expect(exit!.props['map']).toBe('demo2$base1');
    expect(goals.precedence(exit!.id).length).toBeGreaterThan(0);
    expect(goals.secrets.length).toBe(3);
  });

  it('finds a way from the demo1 start to the exit', () => {
    const { routes } = levels.get('demo1')!;
    expect(routes[0]!.route.blocked).toBeUndefined();
    expect(routes[0]!.route.reached).toBe(true);
  });

  it('routes demo2 to base2a and demo3 to the way back', () => {
    const reached = (map: string) => levels.get(map)!.routes.filter((r) => r.route.reached).map((r) => r.exit);
    expect(reached('demo2')).toContain('demo3$base2a');
    expect(reached('demo3')).toContain('demo2$base3b');
  });

  it('gives a path whose edges join up, and a matching time field', () => {
    const { level, routes } = levels.get('demo1')!;
    const leg = routes[0]!.route.legs[0]!;
    const { path } = leg;
    path.edges.forEach((e, i) => expect([e.from, e.to]).toEqual([path.nodes[i], path.nodes[i + 1]]));
    const targets = actionNodes(level, leg.entity, leg.action);
    const direct = shortestPath(level.movement, level.movement.start, targets, { open: 'all' })!;
    expect(timeToGoalField(level.movement, targets, { open: 'all' })[level.movement.start]).toBeCloseTo(direct.seconds, 6);
  });
});

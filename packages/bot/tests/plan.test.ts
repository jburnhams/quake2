import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildLevel, planRoute, type Level, type Route } from '../src/map/index.js';
import { buildTrack, searchRoute } from '../src/plan/index.js';
import { assertBotCommand, createBotSim, observe, replayTape } from '../src/sim/index.js';
import { openPak, ROOT } from '../scripts/common.js';

const PAK = resolve(ROOT, '.paks/baseq2/pak0.pak');

describe('buildTrack', () => {
  const node = (id: number, x: number) => ({ id, position: [x, 0, 0] as const, crouched: false, water: false });
  const edge = (from: number, to: number, kind: 'walk' | 'lift') => ({ from, to, kind, cost: 1, gates: [], touches: [] });
  const level = {
    movement: { nodes: [node(0, 0), node(1, 32), node(2, 64)] },
    goals: { entities: new Map([[7, { classname: 'func_button', model: 3, mins: [70, -8, 0], maxs: [80, 8, 16], position: [0, 0, 0] }]]) },
  } as unknown as Level;
  const leg = (nodes: number[], edges: ReturnType<typeof edge>[]) => ({ action: 'touch' as const, entity: 7, opens: [], path: { nodes, edges, seconds: 1 } });

  it('joins the legs into one line and aims at the middle of a brush entity', () => {
    const route = { legs: [leg([0, 1], [edge(0, 1, 'walk')]), leg([1, 2], [edge(1, 2, 'lift')])], reached: true, seconds: 2 } as Route;
    const track = buildTrack(level, route);
    expect(track.points.map((p) => [p.position[0], p.kind, p.length])).toEqual([[0, 'walk', 0], [32, 'walk', 32], [64, 'lift', 64]]);
    expect(track.legs.map((l) => [l.end, l.model, l.classname, l.target])).toEqual([
      [1, '*3', 'func_button', [75, 0, 8]],
      [2, '*3', 'func_button', [75, 0, 8]],
    ]);
  });
});

describe.skipIf(!existsSync(PAK))('segment search on demo1', () => {
  it('plays from the spawn to the exit with a tape that replays', () => {
    const readFile = openPak(PAK);
    const level = buildLevel(readFile('maps/demo1.bsp')!.slice().buffer as ArrayBuffer, { skill: 1 });
    const track = buildTrack(level, planRoute(level, level.goals.exits[0]!.id));
    const sim = createBotSim({ readFile, map: 'demo1', skill: 1 });
    const result = searchRoute(sim, track, { seed: 1, maxGameSeconds: 90, maxWallSeconds: 600 });

    expect(result).toMatchObject({ finished: true, legsDone: track.legs.length });
    expect(result.health).toBeGreaterThan(0);
    expect(result.kills).toBeGreaterThan(0);
    const tape = sim.tape();
    for (const frame of tape.frames) frame.commands?.forEach(assertBotCommand);
    expect(observe(replayTape(tape, { readFile }))).toEqual(sim.observe());
  }, 600_000);
});

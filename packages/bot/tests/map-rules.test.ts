import { describe, expect, it } from 'vitest';
import {
  actionNodes, allPlayerStarts, buildGoalGraph, planRoute, playerStart, type Level, type MapEntity, type MoveEdge, type MoveNode, type Point, type Solid,
} from '../src/map/index.js';

const entity = (id: number, classname: string, props: Record<string, string> = {}, at: Point = [0, 0, 0]): MapEntity => ({
  id, classname, props, spawnflags: Number(props.spawnflags ?? 0), position: at, offset: at, mins: at, maxs: at,
});
const touch = (id: number) => ({ kind: 'action', action: 'touch', entity: id });
const shoot = (id: number) => ({ kind: 'action', action: 'shoot', entity: id });

describe('player start', () => {
  const starts = [entity(1, 'info_player_start', { targetname: 'other' }), entity(2, 'info_player_start'), entity(3, 'info_player_start', { targetname: 'base1' })];
  it('matches names as the game does', () => {
    expect(playerStart(starts, 'BASE1').id).toBe(3);
    expect(playerStart(starts, 'missing').id).toBe(2);
    expect(playerStart(starts).id).toBe(2);
  });

  it('falls back to deathmatch/coop starts and collects all unique spawns', () => {
    const dmOnly = [
      entity(10, 'info_player_deathmatch', {}, [100, 200, 32]),
      entity(11, 'info_player_deathmatch', {}, [100, 200, 32]),
      entity(12, 'info_player_coop', {}, [300, 400, 32]),
    ];
    expect(playerStart(dmOnly).id).toBe(10);
    expect(allPlayerStarts(dmOnly)).toEqual([[100, 200, 32], [300, 400, 32]]);
    expect(() => playerStart([])).toThrow('map has no player start');

    const teamOnly = [
      entity(20, 'info_player_intermission', {}, [999, 999, 999]),
      entity(21, 'info_player_team1', {}, [10, 20, 30]),
      entity(22, 'info_player_allies', {}, [40, 50, 60]),
    ];
    expect(playerStart(teamOnly).id).toBe(21);
    expect(allPlayerStarts(teamOnly)).toEqual([[10, 20, 30], [40, 50, 60]]);
  });
});

describe('spawn rules in the goal graph', () => {
  const requirement = (id: number, ...list: MapEntity[]) => buildGoalGraph(list).requirement(id);
  const exit = entity(1, 'target_changelevel', { targetname: 'exit' });

  it('lets an ordinary trigger be used remotely, but not a toggle one', () => {
    const button = entity(3, 'func_button', { target: 't' });
    expect(requirement(1, exit, entity(2, 'trigger_once', { targetname: 't', target: 'exit' }), button)).toEqual({ kind: 'any', of: [touch(2), touch(3)] });
    expect(requirement(1, exit, entity(2, 'trigger_multiple', { targetname: 't', target: 'exit', spawnflags: '8' }), button)).toEqual({ kind: 'all', of: [touch(3), touch(2)] });
  });

  it('shoots unnamed explosives and secret doors, and targeted doors with health', () => {
    expect(requirement(2, entity(2, 'func_explosive'))).toEqual(shoot(2));
    expect(requirement(2, entity(2, 'func_door_secret'))).toEqual(shoot(2));
    const button = entity(3, 'func_button', { target: 'd' });
    expect(requirement(2, entity(2, 'func_door', { targetname: 'd', health: '10' }), button)).toEqual({ kind: 'any', of: [touch(3), shoot(2)] });
    expect(requirement(2, entity(2, 'func_door_secret', { targetname: 'd', spawnflags: '1' }), button)).toEqual({ kind: 'any', of: [touch(3), shoot(2)] });
  });

  it('removes a wall through killtarget', () => {
    expect(requirement(2, entity(2, 'func_wall', { targetname: 'w' }), entity(3, 'func_button', { killtarget: 'w' }))).toEqual(touch(3));
  });

  it('needs a timer that starts off to be switched on', () => {
    const button = entity(3, 'func_button', { target: 't' });
    expect(requirement(1, exit, entity(2, 'func_timer', { targetname: 't', target: 'exit' }), button)).toEqual(touch(3));
    expect(requirement(1, exit, entity(2, 'func_timer', { targetname: 't', target: 'exit', spawnflags: '1' }), button)).toEqual({ kind: 'auto' });
  });

  it('counts the uses a counter needs', () => {
    const counter = entity(2, 'trigger_counter', { targetname: 'c', target: 'exit' });
    const once = (id: number) => entity(id, 'trigger_once', { target: 'c' });
    expect(requirement(1, exit, counter, once(3))).toMatchObject({ kind: 'external' });
    expect(requirement(1, exit, counter, once(3), once(4))).toEqual({ kind: 'all', of: [touch(3), touch(4)] });
    expect(requirement(1, exit, counter, entity(3, 'func_button', { target: 'c' }))).toEqual(touch(3));
  });
});

/** a flat open floor of nodes 100 units apart, with a stubbed world */
function stubLevel(entities: MapEntity[], xs: number[], edges: [number, number][], blockers: Solid[] = []): Level {
  const nodes: MoveNode[] = xs.map((x, id) => ({ id, position: [x, 0, 24], crouched: false, water: false }));
  const out: MoveEdge[][] = nodes.map(() => []);
  for (const [from, to] of edges) out[from]!.push({ from, to, kind: 'walk', cost: 1, gates: [], touches: [] });
  // a shot is stopped by whichever blockers are passed in; an item falls to z = 79
  const trace = (start: { x: number; z: number }, mins: { x: number }, _maxs: unknown, end: { x: number; y: number; z: number }, solids: Solid[] = []) =>
    mins.x === -15
      ? { startsolid: false, fraction: 0.5, endpos: { x: end.x, y: end.y, z: 79 } }
      : { startsolid: false, fraction: 1, endpos: end, entity: solids[0]?.entity };
  return {
    world: { trace } as unknown as Level['world'], entities, goals: buildGoalGraph(entities),
    movement: { nodes, out, edges: out.flat(), start: 0, buildMs: 0, truncated: false },
    gates: new Set(), blockers,
  };
}

describe('level actions', () => {
  it('tries the next alternative when the first cannot be reached', () => {
    const level = stubLevel([
      entity(1, 'target_changelevel', { targetname: 'exit' }),
      entity(2, 'trigger_once', { target: 'exit' }, [2000, 0, 24]),
      entity(3, 'trigger_once', { target: 'exit' }, [100, 0, 24]),
    ], [0, 100], [[0, 1]]);
    const route = planRoute(level, 1);
    expect(route.reached).toBe(true);
    expect(route.legs.map((l) => l.entity)).toEqual([3]);
  });

  it('does not shoot through a shut door', () => {
    const door = { entity: 9 } as Solid;
    const level = stubLevel([entity(2, 'func_button', { health: '1' }, [100, 0, 40])], [0], [], [door]);
    expect([...actionNodes(level, 2, 'shoot')]).toEqual([]);
    expect([...actionNodes(level, 2, 'shoot', new Set([9]))]).toEqual([0]);
  });

  it('picks an item up where it rests, not anywhere it fell through', () => {
    const level = stubLevel([entity(2, 'key_blue_key', {}, [0, 0, 96])], [0], []);
    expect([...actionNodes(level, 2, 'pickup')]).toEqual([]);
  });
});

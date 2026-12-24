import { describe, expect, it } from 'vitest';
import { buildGoalGraph, type MapEntity } from '../src/map/index.js';

const entity = (id: number, classname: string, props: Record<string, string> = {}): MapEntity => ({
  id, classname, props, spawnflags: Number(props.spawnflags ?? 0), position: [0, 0, 0], offset: [0, 0, 0], mins: [0, 0, 0], maxs: [0, 0, 0],
});

describe('goal graph', () => {
  // the demo3 shape: a key, a trigger_key that needs it, and the door the key opens
  const goals = buildGoalGraph([
    entity(1, 'key_blue_key'),
    entity(2, 'trigger_multiple', { target: 'slot' }),
    entity(3, 'trigger_key', { targetname: 'slot', target: 'door', item: 'key_blue_key' }),
    entity(4, 'func_door', { targetname: 'door' }),
    entity(5, 'monster_soldier', { target: 'walk' }),
    entity(6, 'path_corner', { targetname: 'walk' }),
  ]);

  it('needs the key and the trigger before the door', () => {
    expect(goals.requirement(4)).toEqual({
      kind: 'all',
      of: [{ kind: 'action', action: 'pickup', entity: 1 }, { kind: 'action', action: 'touch', entity: 2 }],
    });
    expect(goals.precedence(4)).toEqual(expect.arrayContaining([{ before: 3, after: 4 }, { before: 2, after: 3 }, { before: 1, after: 3 }]));
  });

  it('does not treat a walking monster as firing its path', () => {
    expect(goals.activators(6)).toEqual([]);
  });
});

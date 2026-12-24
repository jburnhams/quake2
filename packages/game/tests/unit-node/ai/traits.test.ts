import { describe, expect, it, vi } from 'vitest';
import { normalizeVec3, subtractVec3, type Vec3 } from '@quake2ts/shared';
import { createEntity, createTestContext } from '@quake2ts/test-utils';
import { DIFFICULTIES, aimed, parseMonsterSkills, traitsFor } from '../../../src/ai/traits.js';
import { monster_fire_bullet, monster_fire_shotgun } from '../../../src/entities/monsters/attack.js';

const start = { x: 0, y: 0, z: 0 };
const ahead = { x: 1, y: 0, z: 0 };

describe('a poor shot', () => {
  /** The ways the pellets went, with no spread of the gun's own. */
  function fired(shoot: typeof monster_fire_bullet | 'shotgun') {
    const sys = createTestContext().entities;
    const self = createEntity({ index: 3 });
    self.monsterinfo.traits = traitsFor(parseMonsterSkills('aim:0,variety:0'), self.index);
    const ways: Vec3[] = [];
    const trace = vi.spyOn(sys, 'trace').mockImplementation(((from: Vec3, _mins: unknown, _maxs: unknown, end: Vec3) => {
      ways.push(normalizeVec3(subtractVec3(end, from)));
      return { fraction: 1, endpos: end, allsolid: false, startsolid: false, ent: null };
    }) as unknown as typeof sys.trace);
    if (shoot === 'shotgun') monster_fire_shotgun(self, start, ahead, 2, 1, 0, 0, 3, 0, sys);
    else shoot(self, start, ahead, 2, 1, 0, 0, 0, sys);
    trace.mockRestore();
    return { ways, once: aimed(self, start, ahead, 0, sys) };
  }

  it('strays once with a shotgun, as far as with a machine gun', () => {
    const { ways, once } = fired('shotgun');
    expect(once.x).toBeLessThan(1); // it does stray
    expect(ways).toHaveLength(3);
    for (const way of [...ways, ...fired(monster_fire_bullet).ways]) {
      expect(way.x).toBeCloseTo(once.x, 6);
      expect(way.y).toBeCloseTo(once.y, 6);
      expect(way.z).toBeCloseTo(once.z, 6);
    }
  });
});

describe('a skills string', () => {
  it.each(Object.entries(DIFFICULTIES))('reads %s', (name, level) => {
    expect(parseMonsterSkills(name).level).toBe(level);
  });

  // names every object has, which a link may well carry
  it.each(['constructor', 'toString', '__proto__', 'valueOf'])('leaves out %s, like any name it does not know', (name) => {
    expect(parseMonsterSkills(name)).toEqual(parseMonsterSkills('nonsense'));
    for (const score of Object.values(traitsFor(parseMonsterSkills(name), 1))) expect(score).not.toBeNaN();
  });
});

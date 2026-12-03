
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createTestContext } from '@quake2ts/test-utils';
import { EntitySystem } from '../../../src/entities/system';
import { Entity, MoveType, Solid, DeadFlag } from '../../../src/entities/entity';
import { throwGibs, GIB_METALLIC, GIB_ORGANIC } from '../../../src/entities/gibs';

describe('Mechanical Gibs', () => {
  let context: ReturnType<typeof createTestContext>;
  let sys: EntitySystem;
  let spawnedEntities: Entity[];

  beforeEach(() => {
    vi.clearAllMocks();
    context = createTestContext();
    sys = context.entities;

    spawnedEntities = [];
    sys.spawn = vi.fn(() => {
        const ent = new Entity(spawnedEntities.length + 1);
        spawnedEntities.push(ent);
        return ent;
    });

    sys.modelIndex = vi.fn(() => 1);

  });

  it('throwGibs spawns organic gibs by default', () => {
    const origin = { x: 0, y: 0, z: 0 };
    throwGibs(sys, origin, 100);

    let meatCount = 0;
    spawnedEntities.forEach(ent => {
        if (ent.classname === 'gib') {
             if (ent.movetype === MoveType.Toss) {
                 meatCount++;
             }
        }
    });

    expect(meatCount).toBeGreaterThan(0);
  });

  it('throwGibs spawns metallic gibs when type is GIB_METALLIC', () => {
      const origin = { x: 0, y: 0, z: 0 };

      // @ts-ignore
      throwGibs(sys, origin, 100, GIB_METALLIC);

      let metalCount = 0;
      let organicCount = 0;

      spawnedEntities.forEach(ent => {
          if (ent.classname === 'gib') {
              if (ent.movetype === MoveType.Bounce) {
                  metalCount++;
              } else if (ent.movetype === MoveType.Toss) {
                  organicCount++;
              }
          }
      });

      expect(metalCount).toBeGreaterThan(0);
      expect(organicCount).toBe(0);
  });
  // The tank and the gunner throw what the rerelease's tank_die and gunner_die throw, meat among
  // the metal; the lockstep oracle (oracle/tests/rgame.oracle.test.ts) checks their gibs.
});

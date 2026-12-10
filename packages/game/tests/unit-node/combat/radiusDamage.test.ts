import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { T_RadiusDamage, DamageFlags, DamageMod, MulticastType, Solid, type EntitySystem } from '@quake2ts/game';
import { createEntityFactory, createTestContext, spawnEntity, type TestContext } from '@quake2ts/test-utils';

import { T_RadiusDamage as damageFromBlast } from '../../../src/combat/radius.js';
import { ServerCommand } from '@quake2ts/shared';

describe('T_RadiusDamage', () => {
  let entitySystem: EntitySystem;
  let imports: TestContext['imports'];

  beforeEach(() => {
    const ctx = createTestContext();
    entitySystem = ctx.entities;
    imports = ctx.imports;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('should apply damage to entities within radius', () => {
    const victim = spawnEntity(entitySystem, createEntityFactory({
      origin: { x: 50, y: 0, z: 0 },
      mass: 200,
      takedamage: true,
      health: 100
    }));
    const attacker = spawnEntity(entitySystem, createEntityFactory({
      origin: { x: 200, y: 200, z: 200 },
      mass: 200,
      takedamage: true,
      health: 100
    }));
    const inflictor = { origin: { x: 0, y: 0, z: 0 } };

    const hits = T_RadiusDamage(
      [victim, attacker],
      inflictor,
      attacker,
      100, // damage
      null, // ignore
      100, // radius
      DamageFlags.NONE,
      DamageMod.ROCKET,
      0,
      {},
      imports.multicast
    );

    expect(hits.length).toBe(1);
    expect(hits[0].target).toBe(victim);
    // Distance is 50. Points = 100 - 0.5 * 50 = 75.
    expect(hits[0].appliedDamage).toBe(75);
    expect(victim.health).toBe(25);
  });

  it('should apply half damage to attacker (self-damage)', () => {
    // In Quake 2, the attacker takes half damage from their own radius attacks.
    const attacker = spawnEntity(entitySystem, createEntityFactory({
      origin: { x: 10, y: 0, z: 0 },
      mass: 200,
      takedamage: true,
      health: 100
    }));
    const inflictor = { origin: { x: 0, y: 0, z: 0 } };

    // Distance 10. Points = 100 - 0.5 * 10 = 95.
    // Self damage should be halved: 47.5

    const hits = T_RadiusDamage(
      [attacker],
      inflictor,
      attacker,
      100,
      null,
      120,
      DamageFlags.NONE,
      DamageMod.ROCKET,
      0,
      {},
      imports.multicast
    );

    expect(hits.length).toBe(1);
    expect(hits[0].target).toBe(attacker);

    const expectedDamage = (100 - 0.5 * 10) * 0.5;
    expect(hits[0].appliedDamage).toBe(expectedDamage);
    expect(attacker.health).toBe(100 - expectedDamage);
  });
});

describe('projectile splash damage rulesets', () => {
  const at = (x: number) => ({ x, y: 0, z: 0 });

  it.each([
    { ruleset: 'rerelease', radius: 59, health: 10, impactX: 40 },
    { ruleset: 'v321', radius: 60, health: 30, impactX: 0 },
    { ruleset: 'v321', radius: 59, health: 100, impactX: null },
  ] as const)('applies $ruleset splash damage to a linked brush at radius $radius', ({ ruleset, radius, health, impactX }) => {
    const { entities, imports } = createTestContext();
    Object.assign(entities, { ruleset, isLinked: () => true });
    const inflictor = spawnEntity(entities, createEntityFactory({
      origin: at(0), absmin: at(10), absmax: at(30),
    }));
    const brush = spawnEntity(entities, createEntityFactory({
      solid: Solid.Bsp, origin: at(60), mins: at(-20), maxs: at(20),
      absmin: at(40), absmax: at(80), health: 100, takedamage: true,
    }));

    damageFromBlast(inflictor, null, 100, null, radius, DamageFlags.NONE, DamageMod.R_SPLASH, entities);

    // The brush is exactly at the edge of the classic radius. Rerelease measures
    // damage from the blast box center (20) to the nearest brush face (40).
    expect(brush.health).toBe(health);
    if (impactX === null) {
      expect(imports.multicast).not.toHaveBeenCalled();
    } else {
      expect(imports.multicast).toHaveBeenCalledWith(
        at(impactX), MulticastType.Pvs, ServerCommand.temp_entity, expect.any(Number), at(impactX), expect.anything(),
      );
    }
  });
});

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { T_RadiusDamage, DamageFlags, DamageMod, EntitySystem } from '@quake2ts/game';
import { ServerCommand } from '@quake2ts/shared';
import { Solid } from '../../../src/entities/entity.js';
import { T_RadiusDamage as projectileRadiusDamage } from '../../../src/combat/radius.js';
import { createEntityFactory, createTestContext, spawnEntity, TestContext } from '@quake2ts/test-utils';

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

describe('projectile radius damage by ruleset', () => {
  function setup(ruleset: 'v321' | 'rerelease') {
    const { entities, imports } = createTestContext();
    Object.assign(entities, { ruleset, isLinked: () => true });
    const inflictor = spawnEntity(entities, createEntityFactory({
      origin: { x: 0, y: 0, z: 0 },
      absmin: { x: 0, y: -1, z: -1 },
      absmax: { x: 40, y: 1, z: 1 },
    }));
    const victim = (x: number, halfWidth: number, solid: Solid) => spawnEntity(entities, createEntityFactory({
      solid,
      origin: { x, y: 0, z: 0 },
      mins: { x: -halfWidth, y: -1, z: -1 },
      maxs: { x: halfWidth, y: 1, z: 1 },
      absmin: { x: x - halfWidth, y: -1, z: -1 },
      absmax: { x: x + halfWidth, y: 1, z: 1 },
      takedamage: true,
      health: 100,
      mass: 200,
    }));
    return {
      victim,
      multicast: imports.multicast,
      blast: () => projectileRadiusDamage(inflictor, null, 100, null, 100, DamageFlags.NONE, DamageMod.ROCKET, entities),
    };
  }

  it.each([
    { ruleset: 'v321', health: 40, impactX: 0 },
    { ruleset: 'rerelease', health: 15, impactX: 50 },
  ] as const)('uses the $ruleset blast origin, brush falloff, and impact point', ({ ruleset, health, impactX }) => {
    const { victim, blast, multicast } = setup(ruleset);
    const brush = victim(80, 30, Solid.Bsp);
    blast();

    // Classic: origin 0 to brush center 80. Rerelease: center 20 to near face 50.
    expect(brush.health).toBe(health);
    expect(multicast).toHaveBeenCalledWith(
      { x: impactX, y: 0, z: 0 }, expect.anything(), ServerCommand.temp_entity,
      expect.anything(), { x: impactX, y: 0, z: 0 }, expect.anything(),
    );
  });

  it.each([
    { ruleset: 'v321', health: 50 },
    { ruleset: 'rerelease', health: 100 },
  ] as const)('uses the $ruleset blast origin for the radius cutoff', ({ ruleset, health }) => {
    const { victim, blast } = setup(ruleset);
    const atClassicLimit = victim(-100, 1, Solid.BoundingBox);
    const beyondClassicLimit = victim(-101, 1, Solid.BoundingBox);
    blast();

    expect(atClassicLimit.health).toBe(health);
    expect(beyondClassicLimit.health).toBe(100);
  });
});

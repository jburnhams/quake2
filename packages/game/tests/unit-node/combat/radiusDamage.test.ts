import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { T_RadiusDamage, DamageFlags, DamageMod, EntitySystem } from '@quake2ts/game';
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

  it('passes the raw explosion point in v3.21, and the closest box point otherwise', () => {
    for (const ruleset of ['v321', undefined]) {
      const ctx = createTestContext();
      Object.assign(ctx.entities, { ruleset });
      const victim = spawnEntity(ctx.entities, createEntityFactory({
        origin: { x: 0, y: 0, z: 24.03125 }, health: 1, takedamage: true,
        mins: { x: -16, y: -16, z: -24 }, maxs: { x: 16, y: 16, z: 32 },
      }));
      const origin = { x: 171.097, y: -115.785, z: 0.03125 };
      const inflictor = createEntityFactory({ origin });
      victim.die = vi.fn();
      if (process.env.Q2TS_RADIUS_DEBUG) console.log('radius fixture', ruleset, ctx.entities.ruleset, victim.origin, victim.mins, victim.maxs);
      const hits = T_RadiusDamage([victim], inflictor, null, 150, null, 500,
        DamageFlags.NONE, DamageMod.HG_SPLASH, 9.2, { sys: ctx.entities });
      expect(hits).toHaveLength(1);
      expect(victim.die).toHaveBeenCalledWith(victim, inflictor, null, expect.any(Number),
        ruleset === 'v321' ? origin : { x: 16, y: -16, z: 0.03125 }, DamageMod.HG_SPLASH);
    }
  });

  it('uses the raw inflictor origin under v3.21 even with asymmetric inflictor bounds', () => {
    const ctx = createTestContext();
    Object.assign(ctx.entities, { ruleset: 'v321' });
    const origin = { x: 20, y: -30, z: 40 };
    const inflictor = createEntityFactory({ origin, mins: { x: -5, y: -4, z: -3 }, maxs: { x: 5, y: 4, z: 3 } });
    const victim = spawnEntity(ctx.entities, createEntityFactory({ origin: { x: 0, y: 0, z: 24 }, health: 1, takedamage: true }));
    victim.die = vi.fn();
    T_RadiusDamage([victim], inflictor, null, 200, null, 500, DamageFlags.NONE, DamageMod.HG_SPLASH, 9.2, { sys: ctx.entities });
    expect(victim.die).toHaveBeenCalledWith(victim, inflictor, null, expect.any(Number), origin, DamageMod.HG_SPLASH);
  });
});

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { createTestContext, spawnEntity, createMonsterEntityFactory, createPlayerEntityFactory, TestContext } from '@quake2ts/test-utils';
import { EntitySystem, T_Damage, DamageMod, DamageFlags } from '@quake2ts/game';
import { M_ProcessPain } from '../../../src/ai/monsterPain.js';

describe('Combat System Unit Tests', () => {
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

  it('should inflict damage and reduce health using T_Damage', () => {
    const target = spawnEntity(entitySystem, createMonsterEntityFactory('monster_soldier', {
        health: 100,
        takedamage: true,
        origin: { x: 100, y: 0, z: 0 }
    }));
    // Manually add callbacks
    target.pain = vi.fn();
    target.die = vi.fn();

    const attacker = spawnEntity(entitySystem, createPlayerEntityFactory({
        origin: { x: 0, y: 0, z: 0 }
    }));
    // an alert monster: one with no enemy takes double from a player's first hit (see the next test)
    target.enemy = attacker;

    // Execute actual combat logic
    const dir = { x: 1, y: 0, z: 0 }; // Direction from attacker to target
    const point = { x: 90, y: 0, z: 0 }; // Impact point
    const damage = 20;
    const knockback = 20;
    const dflags = 0;
    const mod = DamageMod.BLASTER;

    const result = T_Damage(
        target,
        attacker, // Inflictor
        attacker, // Attacker
        dir,
        point,
        dir, // normal
        damage,
        knockback,
        dflags,
        mod,
        0, // time
        imports.multicast // multicast
    );

    // Verify state changes: a monster's pain is queued for its next think (M_ProcessPain)
    expect(target.health).toBe(80);
    expect(target.pain).not.toHaveBeenCalled();
    M_ProcessPain(target, entitySystem);
    expect(target.pain).toHaveBeenCalled();
    expect(result).toBeDefined();
    expect(result?.take).toBe(20);

    // Kill it
    T_Damage(target, attacker, attacker, dir, point, dir, 100, 100, dflags, mod, 0, imports.multicast);

    expect(target.health).toBeLessThanOrEqual(0);
    M_ProcessPain(target, entitySystem);
    expect(target.die).toHaveBeenCalled();
  });

  it('doubles a player\'s non-radius hit on a monster with no enemy (id\'s surprise bonus)', () => {
    const makeTarget = () => spawnEntity(entitySystem, createMonsterEntityFactory('monster_soldier', {
        health: 100,
        takedamage: true,
        origin: { x: 100, y: 0, z: 0 }
    }));
    const attacker = spawnEntity(entitySystem, createPlayerEntityFactory({ origin: { x: 0, y: 0, z: 0 } }));
    const dir = { x: 1, y: 0, z: 0 };
    const hit = (target: ReturnType<typeof makeTarget>, dflags = 0) =>
        T_Damage(target, attacker, attacker, dir, dir, dir, 10, 0, dflags, DamageMod.BLASTER, 0, imports.multicast);

    const unaware = makeTarget();
    hit(unaware);
    expect(unaware.health).toBe(80);

    // once it has an enemy only surprise_time (this frame) still doubles a second hit; a later frame does not
    unaware.enemy = attacker;
    hit(unaware);
    expect(unaware.health).toBe(60);
    T_Damage(unaware, attacker, attacker, dir, dir, dir, 10, 0, 0, DamageMod.BLASTER, 1, imports.multicast);
    expect(unaware.health).toBe(50);

    const splashed = makeTarget();
    hit(splashed, DamageFlags.RADIUS);
    expect(splashed.health).toBe(90);
  });
});

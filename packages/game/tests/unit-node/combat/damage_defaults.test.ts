import { describe, expect, it, vi } from 'vitest';
import { createGame } from '@quake2ts/game';
import { createGameImportsAndEngine, createTestContext, spawnEntity, createPlayerEntityFactory } from '@quake2ts/test-utils';
import { T_Damage, type Damageable } from '../../../src/combat/damage.js';
import { DamageMod } from '../../../src/combat/damageMods.js';

// T_Damage needs no options from its caller, as in the C: the game's coop and friendly fire settings
// and its script hooks apply to every hit (the rerelease weapons pass none).
describe('T_Damage without options', () => {
  const ZERO = { x: 0, y: 0, z: 0 };
  const setup = (coop: boolean, friendlyFire: boolean) => {
    const context = createTestContext();
    const sys = context.entities as any;
    Object.defineProperty(sys, 'coop', { value: coop });
    Object.defineProperty(sys, 'friendlyFire', { value: friendlyFire });
    const a = spawnEntity(context.entities, createPlayerEntityFactory({ origin: { x: 100, y: 0, z: 0 } }));
    const b = spawnEntity(context.entities, createPlayerEntityFactory({ origin: { ...ZERO } }));
    b.health = 100;
    b.takedamage = true;
    const hit = () => T_Damage(b as unknown as Damageable, a as unknown as Damageable, a as unknown as Damageable, { x: -1, y: 0, z: 0 }, b.origin, ZERO, 20, 0, 0, DamageMod.RAILGUN, sys.timeSeconds, undefined, undefined, sys);
    return { sys, b, hit };
  };

  it('a coop teammate takes no damage with friendly fire off', () => {
    const { b, hit } = setup(true, false);
    hit();
    expect(b.health).toBe(100);
  });

  it('a coop teammate is hurt with friendly fire on', () => {
    const { b, hit } = setup(true, true);
    hit();
    expect(b.health).toBeLessThan(100);
  });

  it.each([
    { friendlyFire: undefined, health: 100 },
    { friendlyFire: false, health: 100 },
    { friendlyFire: true, health: 80 },
  ])('honors friendlyFire=$friendlyFire with a real game entity system', ({ friendlyFire, health }) => {
    const { imports, engine } = createGameImportsAndEngine();
    const game = createGame(imports, engine, { gravity: { x: 0, y: 0, z: -800 }, coop: true, friendlyFire });
    try {
      const attacker = spawnEntity(game.entities, createPlayerEntityFactory());
      const target = spawnEntity(game.entities, createPlayerEntityFactory({ health: 100, takedamage: true }));

      T_Damage(target as unknown as Damageable, attacker as unknown as Damageable, attacker as unknown as Damageable,
        ZERO, ZERO, ZERO, 20, 0, 0, DamageMod.RAILGUN, 0, undefined, undefined, game.entities);

      expect(target.health).toBe(health);
    } finally {
      game.shutdown();
    }
  });

  it("calls the game's script hooks", () => {
    const { sys, hit } = setup(false, false);
    const onDamage = vi.fn();
    Object.defineProperty(sys, 'scriptHooks', { value: { onDamage } });
    hit();
    expect(onDamage).toHaveBeenCalledTimes(1);
  });
});

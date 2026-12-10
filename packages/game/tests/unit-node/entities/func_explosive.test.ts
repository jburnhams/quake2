import { describe, it, expect, vi, beforeEach } from 'vitest';
import { TempEntity } from '@quake2ts/shared';
import { registerExplosiveSpawns } from '../../../src/entities/explosive.js';
import { SpawnRegistry } from '../../../src/entities/spawn.js';
import { Entity, MoveType, Solid, ServerFlags } from '../../../src/entities/entity.js';
import { createTestContext, createEntityFactory, spawnEntity } from '@quake2ts/test-utils';

describe('func_explosive', () => {
    let registry: SpawnRegistry;
    let context: ReturnType<typeof createTestContext>;

    beforeEach(() => {
        registry = new SpawnRegistry();
        registerExplosiveSpawns(registry);
        context = createTestContext();
        (context.entities as any).isLinked ??= vi.fn(() => true);
    });

    const spawnExplosive = (overrides: Partial<Entity> = {}) => {
        const entity = spawnEntity(context.entities, createEntityFactory({
            classname: 'func_explosive',
            origin: { x: 0, y: 0, z: 0 },
            absmin: { x: -16, y: -16, z: -16 },
            absmax: { x: 16, y: 16, z: 16 },
            ...overrides,
        }));
        registry.get('func_explosive')?.(entity, context);
        return entity;
    };

    it('should initialize untargeted as shootable', () => {
        const ent = spawnExplosive({ targetname: undefined });
        expect(ent.solid).toBe(Solid.Bsp);
        expect(ent.movetype).toBe(MoveType.Push);
        expect(ent.health).toBe(100);
        expect(ent.die).toBeDefined();
        expect(ent.takedamage).toBe(true);
    });

    it('should initialize targeted as NOT shootable by default', () => {
        const ent = spawnExplosive({ targetname: 'some_target' });
        expect(ent.solid).toBe(Solid.Bsp);
        expect(ent.takedamage).toBe(false);
        expect(ent.die).toBeUndefined();
        expect(ent.use).toBeDefined();
    });

    it('should handle ALWAYS_SHOOTABLE flag', () => {
        const ent = spawnExplosive({ targetname: 'some_target', spawnflags: 16 });
        expect(ent.takedamage).toBe(true);
        expect(ent.die).toBeDefined();
        expect(ent.health).toBe(100);
    });

    it('should handle TRIGGER_SPAWN flag', () => {
        const ent = spawnExplosive({ spawnflags: 1 });
        expect(ent.solid).toBe(Solid.Not);
        expect(ent.svflags & ServerFlags.NoClient).toBeTruthy();

        ent.use?.(ent, null, null);

        expect(ent.solid).toBe(Solid.Bsp);
        expect(ent.svflags & ServerFlags.NoClient).toBe(0);
        expect(context.entities.linkentity).toHaveBeenCalledWith(ent);
        expect(context.entities.killBox).toHaveBeenCalledWith(ent);
    });

    it('should explode with its damage and fire its targets', () => {
        const ent = spawnExplosive({ dmg: 200, health: 50 });
        const attacker = spawnEntity(context.entities, createEntityFactory({ classname: 'player' }));

        ent.die?.(ent, ent, attacker, 50, { x: 0, y: 0, z: 0 } as any);

        expect(ent.takedamage).toBe(false);
        expect(context.entities.useTargets).toHaveBeenCalledWith(ent, attacker);
        expect(context.entities.multicast).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.anything(), TempEntity.EXPLOSION1, expect.anything());
    });

    it('should spawn debris on explosion', () => {
        const ent = spawnExplosive({ mass: 200 });
        const spawned = vi.mocked(context.entities.spawn).mock.calls.length;
        ent.die?.(ent, ent, ent, 100, { x: 0, y: 0, z: 0 } as any);
        // two big chunks and eight small ones
        expect(vi.mocked(context.entities.spawn).mock.calls.length - spawned).toBeGreaterThanOrEqual(10);
    });
});

describe('misc_explobox ruleset', () => {
    it('uses 0.75s barrel_burn fuse for sub-90 damage under rerelease ruleset', () => {
        const registry = new SpawnRegistry();
        registerExplosiveSpawns(registry);
        const context = createTestContext();
        (context.entities as any).ruleset = 'rerelease';
        (context.entities as any).timeSeconds = 10.0;
        const barrel = spawnEntity(context.entities, createEntityFactory({ classname: 'misc_explobox' }));
        registry.get('misc_explobox')?.(barrel, context);
        const attacker = spawnEntity(context.entities, createEntityFactory({ classname: 'player' }));

        barrel.die?.(barrel, attacker, attacker, 10, { x: 0, y: 0, z: 0 } as any);

        expect(barrel.timestamp).toBeCloseTo(10.75, 5);
        expect(barrel.takedamage).toBe(true);
    });

    it.each([10, 90, 150])('keeps the classic 0.20s fuse after a lethal hit of %i damage and a second hit', (damage) => {
        const registry = new SpawnRegistry();
        registerExplosiveSpawns(registry);
        const context = createTestContext();
        (context.entities as any).ruleset = 'v321';
        (context.entities as any).timeSeconds = 10.0;
        const barrel = spawnEntity(context.entities, createEntityFactory({ classname: 'misc_explobox' }));
        registry.get('misc_explobox')?.(barrel, context);
        const attacker = spawnEntity(context.entities, createEntityFactory({ classname: 'player' }));

        const hitPoint = { x: 0, y: 0, z: 0 };
        barrel.die!(barrel, attacker, attacker, damage, hitPoint);
        Object.assign(context.entities, { timeSeconds: 10.1 });
        const secondAttacker = spawnEntity(context.entities, createEntityFactory({ classname: 'player' }));
        barrel.die!(barrel, secondAttacker, secondAttacker, 150, hitPoint);

        expect(barrel.nextthink).toBeCloseTo(10.2, 5);
        expect(barrel.takedamage).toBe(false);
        expect(barrel.activator).toBe(attacker);
    });
});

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

    it.each([10, 90, 200])('delays classic lethal hits of %i damage and keeps the original attacker', (damage) => {
        const registry = new SpawnRegistry();
        registerExplosiveSpawns(registry);
        const context = createTestContext();
        Object.assign(context.entities, { ruleset: 'v321', isLinked: () => false });
        const barrel = spawnEntity(context.entities, createEntityFactory({ classname: 'misc_explobox' }));
        registry.get('misc_explobox')!(barrel, context);
        const attacker = spawnEntity(context.entities, createEntityFactory({ classname: 'player' }));
        const secondAttacker = spawnEntity(context.entities, createEntityFactory({ classname: 'player' }));
        const point = { x: 0, y: 0, z: 0 };

        barrel.die!(barrel, attacker, attacker, damage, point);
        const due = context.entities.timeSeconds + 0.2;
        expect(barrel.nextthink).toBeCloseTo(due, 5);
        expect(barrel.takedamage).toBe(false);
        expect(context.entities.multicast).not.toHaveBeenCalled();

        context.entities.beginFrame(due - 0.1);
        barrel.die!(barrel, secondAttacker, secondAttacker, damage, point);
        expect(barrel.nextthink).toBeCloseTo(due, 5);
        expect(barrel.activator).toBe(attacker);
        expect(context.entities.multicast).not.toHaveBeenCalled();

        context.entities.beginFrame(due);
        barrel.think!(barrel);
        expect(context.entities.multicast).toHaveBeenCalledWith(
            expect.anything(), expect.anything(), expect.anything(), TempEntity.EXPLOSION1, expect.anything(),
        );
        expect(barrel.inUse).toBe(false);
    });
});

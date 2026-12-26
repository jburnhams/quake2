import { describe, it, expect, vi, beforeEach, Mock } from 'vitest';
import { EntitySystem } from '../../../src/entities/system.js';
import { createTestContext, createTestGame, spawnEntityFromDictionary, createEntityFactory } from '@quake2ts/test-utils';
import { SP_func_object } from '../../../src/entities/misc.js';
import { SP_target_actor } from '../../../src/entities/monsters/actor.js';
import { MoveType, ServerFlags, Solid } from '../../../src/entities/entity.js';
import * as damageModule from '../../../src/combat/damage.js';

// Mock T_Damage
vi.mock('../../../src/combat/damage.js', () => ({
    T_Damage: vi.fn(),
}));

describe('Misc Entities', () => {
    // Use createTestGame to get a fully initialized game instance with registry
    const { game } = createTestGame();
    const entities = game.entities;

    it('misc_teleporter should be created', () => {
        const entity = spawnEntityFromDictionary(entities, { classname: 'misc_teleporter' });
        expect(entity).toBeDefined();
    });

    it('misc_teleporter_dest should be created', () => {
        const entity = spawnEntityFromDictionary(entities, { classname: 'misc_teleporter_dest' });
        expect(entity).toBeDefined();
    });

    it('misc_explobox should be created with correct properties', () => {
        const entity = spawnEntityFromDictionary(entities, { classname: 'misc_explobox' });
        expect(entity).toBeDefined();
        expect(entity.solid).toBe(Solid.BoundingBox); // a barrel model, not a brush (g_misc.c)
        expect(entity.maxs).toEqual({ x: 16, y: 16, z: 40 });
        expect(entity.movetype).toBe(MoveType.Step); // SP_misc_explobox: it can be pushed and falls
        expect(entity.mass).toBe(50);
    });

    it('misc_banner should be created with correct properties', () => {
        const entity = spawnEntityFromDictionary(entities, { classname: 'misc_banner' });
        expect(entity).toBeDefined();
        expect(entity.solid).toBe(Solid.Not);
        expect(entity.movetype).toBe(MoveType.None);
    });

    it('misc_deadsoldier should be created with correct properties', () => {
        const entity = spawnEntityFromDictionary(entities, { classname: 'misc_deadsoldier' });
        expect(entity).toBeDefined();
        expect(entity.solid).toBe(Solid.BoundingBox); // a corpse model, not a brush (g_misc.c)
        expect(entity.movetype).toBe(MoveType.None);
    });

    it('misc_gib_arm should be created with correct properties', () => {
        const entity = spawnEntityFromDictionary(entities, { classname: 'misc_gib_arm' });
        expect(entity).toBeDefined();
        expect(entity.solid).toBe(Solid.Not);
        expect(entity.movetype).toBe(MoveType.Toss);
    });
});

describe('func_object', () => {
    let context: ReturnType<typeof createTestContext>;
    let sys: EntitySystem;

    beforeEach(() => {
        context = createTestContext();
        sys = context.entities;
        vi.clearAllMocks();
    });

    it('initializes correctly', () => {
        const ent = createEntityFactory({
            classname: 'func_object',
            origin: { x: 10, y: 20, z: 30 },
            model: '*1'
        });

        SP_func_object(ent, { entities: sys } as any);

        expect(ent.movetype).toBe(MoveType.Push);
        expect(ent.solid).toBe(Solid.Bsp);

        // Execute the think function to complete initialization
        expect(ent.think).toBeDefined();
        if (ent.think) {
             ent.think(ent, sys);
        }

        // After release, properties should be updated
        expect(ent.movetype).toBe(MoveType.Toss);
        expect(ent.touch).toBeDefined();
        expect(ent.velocity).toEqual({ x: 0, y: 0, z: 0 });
    });

    it('aligns to floor on startup', () => {
        const ent = createEntityFactory({
            classname: 'func_object',
            origin: { x: 0, y: 0, z: 100 },
            model: '*1'
        });

        // Mock trace to simulate floor below
        (sys.trace as Mock).mockReturnValue({
            fraction: 0.5,
            endpos: { x: 0, y: 0, z: 50 },
            plane: undefined,
            surface: undefined,
            ent: undefined,
            contents: 0,
            startsolid: false,
            allsolid: false
        });

        SP_func_object(ent, { entities: sys } as any);

        // Verify that a think function is scheduled to handle the drop
        expect(ent.nextthink).toBeGreaterThan(0);

        // Execute the think function
        if (ent.think) {
            ent.think(ent, sys);
        }

        // Verify that the entity is set to toss, allowing physics to handle gravity
        expect(ent.movetype).toBe(MoveType.Toss);
    });

    it('kills blocking entities on impact', () => {
        const ent = createEntityFactory({
            classname: 'func_object',
            // spawnflags: 1 - Removed because it prevents immediate think initialization
        });

        SP_func_object(ent, { entities: sys } as any);

        // Initialize entity state
        if (ent.think) ent.think(ent, sys);

        const obstacle = createEntityFactory({
            classname: 'player',
            health: 100,
            takedamage: true
        });

        // Verify that touch damage logic triggers T_Damage
        if (ent.touch) {
            ent.touch(ent, obstacle, undefined, undefined, sys);
        }

        expect(damageModule.T_Damage).toHaveBeenCalled();
    });
});

describe('rerelease vs v321 decorative & target_actor spawns', () => {
    it.each([
        ['misc_eastertank', 0.05, 0.1],
        ['misc_easterchick', 0.05, 0.1],
        ['misc_easterchick2', 0.05, 0.1],
    ])('%s sets nextthink to %ss in rerelease and %ss in v321', (classname, rereleaseDelay, v321Delay) => {
        const rr = createTestGame({ config: { ruleset: 'rerelease' } }).game.entities;
        const rrEnt = spawnEntityFromDictionary(rr, { classname });
        expect(rrEnt.nextthink).toBeCloseTo(rr.timeSeconds + rereleaseDelay, 5);

        const v321 = createTestGame({ config: { ruleset: 'v321' } }).game.entities;
        const v321Ent = spawnEntityFromDictionary(v321, { classname });
        expect(v321Ent.nextthink).toBeCloseTo(v321.timeSeconds + v321Delay, 5);
    });

    it('SP_target_actor sets svflags to ServerFlags.NoClient (not Respawning)', () => {
        const context = createTestContext();
        const target = createEntityFactory({ classname: 'target_actor', targetname: 't_actor' });
        SP_target_actor(target, context as any);

        expect(target.svflags).toBe(ServerFlags.NoClient);
        expect(target.svflags & ServerFlags.Respawning).toBe(0);
    });
});

describe('misc_blackhole and CTF banners', () => {
    it('misc_blackhole rounds nextthink/timestamp to whole ms and sets auto noise sound', () => {
        const { game } = createTestGame({ config: { ruleset: 'rerelease' } });
        const sys = game.entities;
        sys.beginFrame(0.05);
        const bh = sys.spawn();
        bh.classname = 'misc_blackhole';
        bh.spawnflags = 1;
        sys.getSpawnFunction('misc_blackhole')?.(bh, {
            entities: sys,
            keyValues: { classname: 'misc_blackhole', spawnflags: '1' },
            health_multiplier: 1,
            warn: vi.fn(),
            free: (e) => sys.free(e),
        });
        expect(bh.nextthink).toBe(0.1);
        expect(bh.sound).toBeGreaterThan(0);
        expect(bh.loop_attenuation).toBe(1);

        // First think at 0.05 sets timestamp to exact 0.15 (not 0.15000000000000002)
        bh.think?.(bh, sys);
        expect(bh.frame).toBe(1);
        expect(bh.timestamp).toBe(0.15);
        expect(bh.nextthink).toBe(0.05 + sys.frameTimeSeconds);

        // Frame advances at exact t = 0.15
        sys.beginFrame(0.15);
        bh.think?.(bh, sys);
        expect(bh.frame).toBe(2);
        expect(bh.timestamp).toBe(0.25);
    });

    it.each([
        ['misc_ctf_banner', 0],
        ['misc_ctf_small_banner', 1],
    ])('%s spawns with expected skin/frame range and advances frame', (classname, spawnflags) => {
        const { game } = createTestGame({ config: { ruleset: 'rerelease' } });
        const sys = game.entities;
        sys.beginFrame(0.2);
        const banner = sys.spawn();
        banner.classname = classname;
        banner.spawnflags = spawnflags;
        sys.getSpawnFunction(classname)?.(banner, {
            entities: sys,
            keyValues: { classname, spawnflags: String(spawnflags) },
            health_multiplier: 1,
            warn: vi.fn(),
            free: (e) => sys.free(e),
        });
        expect(banner.modelindex).toBeGreaterThan(0);
        expect(banner.skin).toBe(spawnflags);
        expect(banner.frame).toBeGreaterThanOrEqual(0);
        expect(banner.frame).toBeLessThan(16);
        expect(banner.nextthink).toBe(0.3);

        const prevFrame = banner.frame;
        banner.think?.(banner, sys);
        expect(banner.frame).toBe((prevFrame + 1) % 16);
    });

    it('misc_amb4 registers world/amb4.wav and loops every 2.7s', () => {
        const { game } = createTestGame({ config: { ruleset: 'rerelease' } });
        const sys = game.entities;
        const soundSpy = vi.spyOn(sys, 'sound');
        const soundIndexSpy = vi.spyOn(sys, 'soundIndex');
        sys.beginFrame(0.5);
        const amb = sys.spawn();
        amb.classname = 'misc_amb4';
        sys.getSpawnFunction('misc_amb4')?.(amb, {
            entities: sys,
            keyValues: { classname: 'misc_amb4' },
            health_multiplier: 1,
            warn: vi.fn(),
            free: (e) => sys.free(e),
        });

        expect(soundIndexSpy).toHaveBeenCalledWith('world/amb4.wav');
        expect(amb.nextthink).toBe(1.5);
        expect(amb.think).toBeDefined();

        sys.beginFrame(1.5);
        amb.think?.(amb, sys);
        expect(amb.nextthink).toBe(4.2);
        expect(soundSpy).toHaveBeenCalledWith(amb, 2, 'world/amb4.wav', 1, 0, 0);
    });
});

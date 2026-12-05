import { describe, it, expect, vi } from 'vitest';
import { KillBox } from '../../../src/dm/game.js';
import { MoveType, Solid } from '../../../src/entities/entity.js';
import { EntitySystem } from '../../../src/entities/system.js';

/** G_KillBox on a real entity system: the host's area query is the grid of the system itself. */
function world() {
    const engine = { sound: vi.fn(), centerprintf: vi.fn(), modelIndex: () => 1 } as any;
    const imports = { trace: vi.fn(), pointcontents: () => 0, multicast: vi.fn(), unicast: vi.fn(), configstring: vi.fn(), areaEdicts: () => null } as any;
    const sys = new EntitySystem(engine, imports, { x: 0, y: 0, z: -800 }, 1024);
    const make = (solid: Solid) => {
        const e = sys.spawn();
        e.origin = { x: 100, y: 100, z: 100 };
        e.mins = { x: -16, y: -16, z: -24 };
        e.maxs = { x: 16, y: 16, z: 32 };
        e.solid = solid;
        sys.linkentity(e);
        return e;
    };
    return { sys, make };
}

describe('KillBox', () => {
    it('telefrags what stands in the spawning entity box with 100000 damage', () => {
        const { sys, make } = world();
        const attacker = make(Solid.BoundingBox);
        const victim = make(Solid.BoundingBox);
        victim.takedamage = true;
        victim.health = 100;
        victim.die = vi.fn();

        KillBox(attacker, sys);

        expect(victim.health).toBe(-999); // killed: the health clamps
        expect(victim.die).toHaveBeenCalled();
    });

    it('spares triggers, brush entities, the undamageable and a noclipping spectator\'s victims', () => {
        const { sys, make } = world();
        const attacker = make(Solid.BoundingBox);
        const bystanders = [make(Solid.Trigger), make(Solid.Bsp), make(Solid.BoundingBox)];
        for (const b of bystanders) {
            b.takedamage = b !== bystanders[2];
            b.health = 100;
        }

        KillBox(attacker, sys);
        expect(bystanders.map((b) => b.health)).toEqual([100, 100, 100]);

        // a spectator (noclip) kills nothing, even what is damageable and solid
        const solid = make(Solid.BoundingBox);
        solid.takedamage = true;
        solid.health = 100;
        attacker.movetype = MoveType.Noclip;
        KillBox(attacker, sys);
        expect(solid.health).toBe(100);
    });
});

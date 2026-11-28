import { describe, expect, it, vi, beforeEach } from 'vitest';
import { createTestContext, spawnEntity, createEntityFactory, createPlayerEntityFactory } from '@quake2ts/test-utils';
import { player_pain } from '../../../src/entities/player.js';
import { ClientEndServerFrame } from '../../../src/player/view.js';
import { Entity } from '../../../src/entities/entity.js';

describe('Player Damage Kick', () => {
    let context: ReturnType<typeof createTestContext>;
    let player: Entity;
    let attacker: Entity;

    beforeEach(() => {
        context = createTestContext();

        player = spawnEntity(context.entities, createPlayerEntityFactory({
            origin: { x: 0, y: 0, z: 0 },
            angles: { x: 0, y: 0, z: 0 }
        }));

        // Attacker is just an entity
        attacker = spawnEntity(context.entities, createEntityFactory({
             origin: { x: 100, y: 0, z: 0 }
        }));
    });

    it('applies pitch kick on damage', () => {
        // Damage of 10
        player_pain(player, attacker, 10, 10, context.entities);

        // Should have pitch kick (x). Q2 usually kicks up (negative x)
        expect(player.client!.kick_angles.x).toBeLessThan(0);
        // Magnitude roughly proportional to damage (min 10 in Q2)
        expect(Math.abs(player.client!.kick_angles.x)).toBeGreaterThanOrEqual(10);
    });

    it('applies roll kick based on side direction (attacker on right)', () => {
        // Player facing East (0). Attacker at (0, -100, 0) -> South (Right side of East?)
        // Q2 coords: X forward, Y left, Z up.
        // Facing 0 (X+): Right is Y- (South).

        attacker.origin = { x: 0, y: -100, z: 0 }; // Right side

        player_pain(player, attacker, 10, 10, context.entities);

        // Should roll. Roll is z component of kick_angles.
        // If hit from right, roll left (positive z? or negative?).
        // Q2: kick_roll = damage * side.
        // side = Dot(dir, right).
        // dir = attacker - player = (0, -100, 0). Normalized (0, -1, 0).
        // right vector for angle 0: (0, -1, 0).
        // side = 0*0 + (-1)*(-1) + 0 = 1.
        // kick_roll = 10 * 1 = 10.

        expect(player.client!.kick_angles.z).toBeGreaterThan(0);
        expect(player.client!.kick_angles.z).toBeCloseTo(10, 0);
    });

    it('applies roll kick based on side direction (attacker on left)', () => {
        attacker.origin = { x: 0, y: 100, z: 0 }; // Left side (Y+)

        player_pain(player, attacker, 10, 10, context.entities);

        // side = Dot((0,1,0), (0,-1,0)) = -1.
        // kick_roll = -10.

        expect(player.client!.kick_angles.z).toBeLessThan(0);
        expect(player.client!.kick_angles.z).toBeCloseTo(-10, 0);
    });

    it('fades the damage kick out over the next half second (SV_CalcViewOffset)', () => {
        player.client!.v_angle = { x: 0, y: 0, z: 0 };
        player_pain(player, attacker, 20, 20, context.entities.timeSeconds);
        const pitch = player.client!.v_dmg_pitch!;
        expect(pitch).toBeLessThan(0);

        // the first 75 ms ramp the kick in, the rest fade it out
        const at = (dt: number) => {
            (context.entities as any).timeSeconds = player.client!.v_dmg_time! - 0.575 + dt;
            ClientEndServerFrame(player, context.entities);
            return player.client!.ps!.kick_angles.x;
        };
        expect(at(0.075)).toBeCloseTo(pitch, 5);
        expect(at(0.3)).toBeGreaterThan(pitch);
        expect(at(0.3)).toBeLessThan(0);
        expect(at(0.6)).toBeCloseTo(0, 5);
    });
});

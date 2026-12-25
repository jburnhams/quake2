import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SelectSpawnPoint, SelectDeathmatchSpawnPoint } from '../../src/entities/spawn.js';
import { createPlayerEntityFactory, createEntityFactory, spawnEntity, createTestContext, createTestGame } from '@quake2ts/test-utils';

describe('Deathmatch Spawn', () => {
    let context: ReturnType<typeof createTestContext>;

    beforeEach(() => {
        context = createTestContext();
        context.entities.deathmatch = true;
    });

    it('SelectDeathmatchSpawnPoint takes the spot farthest from the living players', () => {
        const { game } = createTestGame({ config: { deathmatch: true } });
        game.entities.reserveClientSlots(1);
        const player = game.entities.spawnClient();
        player.health = 100;
        const at = (x: number) => spawnEntity(game.entities, createEntityFactory({
            classname: 'info_player_deathmatch',
            origin: { x, y: 0, z: 0 }
        }));
        const near = at(100);
        const far = at(900);

        player.origin = { x: 0, y: 0, z: 0 };
        expect(SelectDeathmatchSpawnPoint(game.entities)).toBe(far);
        player.origin = { x: 1000, y: 0, z: 0 };
        expect(SelectDeathmatchSpawnPoint(game.entities)).toBe(near);
    });

    it('SelectDeathmatchSpawnPoint should fall back to info_player_start if no deathmatch spots', () => {
        const start = spawnEntity(context.entities, createEntityFactory({
            classname: 'info_player_start',
            origin: { x: 10, y: 10, z: 10 }
        }));

        const selected = SelectSpawnPoint(context.entities);
        expect(selected).toBe(start);
    });
});

describe('GameExports Respawn', () => {
    it('respawn should reset player state', () => {
        const { game } = createTestGame({
            config: { deathmatch: true }
        });

        vi.spyOn(game.random, 'frandom').mockReturnValue(0);

        spawnEntity(game.entities, createEntityFactory({
            classname: 'info_player_deathmatch',
            origin: { x: 500, y: 500, z: 500 },
            angles: { x: 0, y: 90, z: 0 }
        }));

        const player = spawnEntity(game.entities, createPlayerEntityFactory({
            health: 0,
            deadflag: 2 // Dead
        }));

        game.respawn(player);

        expect(player.health).toBe(100);
        expect(player.deadflag).toBe(0);
        expect(player.origin.x).toBe(500);
        expect(player.origin.y).toBe(500);
        expect(player.origin.z).toBe(510); // SelectSpawnPoint lifts the player 9 units off the spot, PutClientOnSpawnPoint 1 more
        expect(player.classname).toBe('player');
    });
});

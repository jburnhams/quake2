import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SelectSpawnPoint, SelectDeathmatchSpawnPoint } from '../../src/entities/spawn.js';
import { KeyId } from '../../src/inventory/playerInventory.js';
import { STAT_KEY_A } from '../../src/player/hud.js';
import { createPlayerInventory } from '../../src/inventory/index.js';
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

    it('respawn grants key_nuke on rboss in rerelease non-deathmatch only', () => {
        const cases: Array<{ mapname: string; deathmatch: boolean; ruleset: 'rerelease' | 'v321'; expectKey: boolean }> = [
            { mapname: 'rboss', deathmatch: false, ruleset: 'rerelease', expectKey: true },
            { mapname: 'RBOSS', deathmatch: false, ruleset: 'rerelease', expectKey: true },
            { mapname: 'rboss', deathmatch: true, ruleset: 'rerelease', expectKey: false },
            { mapname: 'rboss', deathmatch: false, ruleset: 'v321', expectKey: false },
            { mapname: 'base1', deathmatch: false, ruleset: 'rerelease', expectKey: false },
        ];

        for (const c of cases) {
            const { game } = createTestGame({ config: { deathmatch: c.deathmatch, ruleset: c.ruleset } });
            game.entities.level.mapname = c.mapname;
            spawnEntity(game.entities, createEntityFactory({
                classname: c.deathmatch ? 'info_player_deathmatch' : 'info_player_start',
                origin: { x: 0, y: 0, z: 0 },
            }));
            const player = spawnEntity(game.entities, createPlayerEntityFactory());
            game.respawn(player);
            expect(player.client?.inventory.keys.has(KeyId.Nuke)).toBe(c.expectKey);
        }
    });

    it('snapshot preserves STAT_KEY_A slots populated for rboss nuke key', () => {
        const { game, engine } = createTestGame({ config: { deathmatch: false, ruleset: 'rerelease' } });
        engine.imageIndex = vi.fn((name: string) => (name === 'i_nuke' ? 59 : 1));
        game.entities.level.mapname = 'rboss';
        game.entities.reserveClientSlots(1);
        spawnEntity(game.entities, createEntityFactory({
            classname: 'info_player_start',
            origin: { x: 0, y: 0, z: 0 },
        }));

        const player = game.clientBegin({ inventory: createPlayerInventory(), stats: [] } as any);
        expect(player.client?.inventory.keys.has(KeyId.Nuke)).toBe(true);
        expect(player.client?.ps.stats?.[STAT_KEY_A]).toBe(59);

        const snap = game.frame({ frame: 1, deltaMs: 25, nowMs: 25 });
        expect(snap.state.stats[STAT_KEY_A]).toBe(59);
    });
});

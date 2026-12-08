// Prox mine (g_rogue_newweap.cpp fire_prox): the mine's setup; its flight and landing are compared
// with id's game by the fuzz case arena-prox.
import { describe, it, expect } from 'vitest';
import { fire_prox } from '../../../../src/entities/projectiles/prox.js';
import { createGame } from '../../../../src/index.js';
import { MoveType, ServerFlags } from '../../../../src/entities/entity.js';
import { EntityFlags } from '../../../../src/entities/enums.js';
import { createGameImportsAndEngine } from '@quake2ts/test-utils';

describe('fire_prox', () => {
    it('lobs a damageable, mechanical mine whose damage and life follow the multiplier', () => {
        const { imports, engine } = createGameImportsAndEngine();
        const game = createGame(imports, engine, { gravity: { x: 0, y: 0, z: -800 } });
        game.init(0);
        const player = game.entities.spawn();
        player.classname = 'player';
        game.entities.finalizeSpawn(player);

        const mine = fire_prox(player, { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }, 4, 600, game.entities);
        expect(mine.movetype).toBe(MoveType.Bounce);
        expect(mine.svflags & ServerFlags.Projectile).toBeTruthy();
        expect(mine.flags & EntityFlags.Damageable).toBeTruthy();
        expect(mine.flags & EntityFlags.Mechanical).toBeTruthy();
        expect(mine.dmg).toBe(360);
        // quad x4: 15 s of life
        expect(mine.timestamp - game.entities.timeSeconds).toBeCloseTo(15, 3);
        expect(mine.velocity.x).toBe(600);
        expect(mine.velocity.z).toBeGreaterThan(150);
    });
});

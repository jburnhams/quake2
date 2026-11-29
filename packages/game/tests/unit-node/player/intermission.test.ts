import { describe, expect, it } from 'vitest';
import { createTestContext, spawnEntity, createPlayerEntityFactory } from '@quake2ts/test-utils';
import { EntityEvent, PmType } from '@quake2ts/shared';
import { MoveType, Solid } from '../../../src/entities/entity.js';
import { MoveClientToIntermission } from '../../../src/player/intermission.js';

describe('MoveClientToIntermission', () => {
  it('freezes the player at the intermission spot with no model, gun or powerups', () => {
    const context = createTestContext();
    const player = spawnEntity(context.entities, createPlayerEntityFactory({ origin: { x: 1, y: 2, z: 3 } }));
    context.entities.level.intermission_origin = { x: 100, y: 200, z: 300 };
    context.entities.level.intermission_angle = { x: 10, y: 90, z: 0 };
    const client = player.client!;
    client.quad_time = 30;
    client.gunindex = 4;
    player.modelindex = 255;

    MoveClientToIntermission(player, context.entities);

    expect(player.origin).toEqual({ x: 100, y: 200, z: 300 });
    expect((client.ps as { viewangles: unknown }).viewangles).toEqual({ x: 10, y: 90, z: 0 });
    expect(client.v_angle).toEqual({ x: 10, y: 90, z: 0 }); // what the snapshot sends as the view
    expect(client.pm_type).toBe(PmType.Freeze);
    expect(player.event).toBe(EntityEvent.OtherTeleport);
    expect(client.gunindex).toBe(0);
    expect(client.quad_time).toBe(0);
    expect(player).toMatchObject({ modelindex: 0, viewheight: 0, solid: Solid.Not, movetype: MoveType.Noclip });

    // already frozen: no second teleport event
    player.event = 0;
    MoveClientToIntermission(player, context.entities);
    expect(player.event).toBe(0);
  });
});

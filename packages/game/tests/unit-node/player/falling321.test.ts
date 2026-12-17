import { describe, it, expect } from 'vitest';
import { createPlayerClientFactory, createTestGame } from '@quake2ts/test-utils';
import { P_FallingDamage321, EV_FALL, EV_FALLFAR, EV_FALLSHORT, EV_FOOTSTEP } from '../../../src/player/view.js';

// 3.21 P_FallingDamage (p_view.c): the speed lost since the last frame's oldvelocity, on landing
function setup() {
  const result = createTestGame({ config: { deathmatch: false } }) as any;
  const player = result.game.clientBegin(createPlayerClientFactory());
  const sys = result.entities ?? result.game.entities;
  sys.ruleset = 'v321';
  return { player, sys };
}

describe('P_FallingDamage321', () => {
  it('lands: footstep below 15, short fall to 30, over 30 hurts (delta - 30) / 2', () => {
    const { player, sys } = setup();
    player.groundentity = sys.world;
    player.waterlevel = 0;
    player.health = 100;
    player.velocity = { x: 0, y: 0, z: 0 };

    player.event = 0;
    player.client.oldvelocity = { x: 0, y: 0, z: -300 }; // 9
    P_FallingDamage321(player, sys);
    expect(player.event).toBe(EV_FOOTSTEP);
    expect(player.health).toBe(100);

    player.client.oldvelocity = { x: 0, y: 0, z: -500 }; // 25
    P_FallingDamage321(player, sys);
    expect(player.event).toBe(EV_FALLSHORT);
    expect(player.client.fall_value).toBe(12.5);
    expect(player.health).toBe(100);

    player.client.oldvelocity = { x: 0, y: 0, z: -700 }; // 49
    P_FallingDamage321(player, sys);
    expect(player.event).toBe(EV_FALL);
    expect(player.health).toBe(100 - 9);

    player.health = 100;
    player.client.oldvelocity = { x: 0, y: 0, z: -800 }; // 64
    P_FallingDamage321(player, sys);
    expect(player.event).toBe(EV_FALLFAR);
    expect(player.health).toBe(100 - 17);
  });

  it('counts the old speed while airborne and slowing, and nothing under water', () => {
    const { player, sys } = setup();
    player.groundentity = null;
    player.velocity = { x: 0, y: 0, z: -100 };
    player.client.oldvelocity = { x: 0, y: 0, z: -700 };
    player.health = 100;
    P_FallingDamage321(player, sys);
    expect(player.health).toBe(100 - 9);

    player.health = 100;
    player.waterlevel = 3;
    P_FallingDamage321(player, sys);
    expect(player.health).toBe(100);
  });

  it('an airborne player that is not slowing takes nothing', () => {
    const { player, sys } = setup();
    player.groundentity = null;
    player.velocity = { x: 0, y: 0, z: -800 };
    player.client.oldvelocity = { x: 0, y: 0, z: -700 };
    player.health = 100;
    P_FallingDamage321(player, sys);
    expect(player.health).toBe(100);
  });
});

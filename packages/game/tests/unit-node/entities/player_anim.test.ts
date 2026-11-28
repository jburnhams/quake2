import { createPlayerInventory } from '../../../src/inventory/index.js';

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { player_die } from '../../../src/entities/player.js';
import { ClientEndServerFrame, MODELINDEX_PLAYER } from '../../../src/player/view.js';
import { Entity } from '../../../src/entities/entity.js';
import { EntitySystem } from '../../../src/entities/system.js';
import { DeadFlag } from '../../../src/entities/entity.js';
import {
    FRAME_run1, FRAME_run6,
    FRAME_stand01, FRAME_stand40,
    ANIM_BASIC, ANIM_DEATH, ANIM_PAIN, ANIM_ATTACK, ANIM_REVERSED
} from '../../../src/entities/player_anim.js';

describe('Player Animation System', () => {
  let entity: Entity;
  let sys: EntitySystem;

  beforeEach(() => {
    sys = {
      timeSeconds: 100,
      sound: vi.fn(),
      soundIndex: vi.fn(() => 0),
      imageIndex: vi.fn(() => 0),
      scheduleThink: vi.fn(),
      rng: { irandom: () => 0 },
    } as unknown as EntitySystem;

    entity = {
      client: {
        inventory: createPlayerInventory(),
        weaponStates: {},
        buttons: 0,
        anim_priority: ANIM_BASIC,
        anim_end: 0,
      },
      velocity: { x: 0, y: 0, z: 0 },
      angles: { x: 0, y: 0, z: 0 },
      modelindex: MODELINDEX_PLAYER,
      groundentity: {},
      index: 1,
      viewheight: 22,
      frame: 0,
      deadflag: DeadFlag.Alive,
    } as unknown as Entity;
  });

  // G_SetClientFrame runs from ClientEndServerFrame, on a player model standing on something.
  const endFrame = () => ClientEndServerFrame(entity, sys);

  it('should play stand animation when idle', () => {
    entity.velocity = { x: 0, y: 0, z: 0 };
    entity.frame = 0;
    entity.client!.anim_run = true; // was running: stopping starts the stand

    endFrame();

    expect(entity.frame).toBe(FRAME_stand01);
    expect(entity.client!.anim_end).toBe(FRAME_stand40);
    expect(entity.client!.anim_priority).toBe(ANIM_BASIC);
  });

  it('should play run animation when moving', () => {
    entity.velocity = { x: 100, y: 0, z: 0 };

    endFrame();

    expect(entity.frame).toBe(FRAME_run1);
    expect(entity.client!.anim_end).toBe(FRAME_run6);
  });

  it('should not override attack animation with movement', () => {
    entity.client!.anim_priority = ANIM_ATTACK;
    entity.velocity = { x: 100, y: 0, z: 0 };
    entity.frame = 100; // Some attack frame
    entity.client!.anim_end = 110;

    endFrame();

    // Should NOT change to run frame, but continue attack animation
    expect(entity.frame).not.toBe(FRAME_run1);
    expect(entity.frame).toBe(101); // Incremented
  });

  it('should handle reverse animation', () => {
    // ANIM_REVERSED runs the frames down to anim_end
    entity.client!.anim_priority = ANIM_ATTACK | ANIM_REVERSED;
    entity.frame = 20;
    entity.client!.anim_end = 10;

    endFrame();

    expect(entity.frame).toBe(19); // Should decrement
  });

  it('steps the animation at 10 Hz', () => {
    entity.client!.anim_priority = ANIM_ATTACK;
    entity.frame = 100;
    entity.client!.anim_end = 110;
    endFrame();
    expect(entity.frame).toBe(101);
    endFrame(); // the same moment: too soon for the next frame
    expect(entity.frame).toBe(101);
  });

  it('should handle pain animation priority', () => {
      // the frame's damage starts the pain animation at the end of the frame (P_DamageFeedback)
      entity.client!.damage_blood = 10;
      entity.velocity = { x: 100, y: 0, z: 0 };
      endFrame();
      expect(entity.client!.anim_priority).toBe(ANIM_PAIN);

      // Should stick to pain
      expect(entity.frame).not.toBe(FRAME_run1);
  });
});

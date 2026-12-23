import { describe, it, expect, vi, beforeEach } from 'vitest';
import { M_SlotsLeft, SP_monster_widow } from '../../../../../src/entities/monsters/rogue/widow.js';
import { AttackState } from '../../../../../src/ai/constants.js';
import { createTestContext } from '@quake2ts/test-utils';
import { Entity } from '../../../../../src/entities/entity.js';

describe('monster_widow behavior', () => {
  let context: any;
  let entity: Entity;

  beforeEach(() => {
    context = createTestContext();
    context.health_multiplier = 1.0;
    context.entities.skill = 2; // Skill 2 => 4 slots

    // Fix mock RNG if needed by test logic
    context.entities.rng.frandom = vi.fn().mockReturnValue(0.5);

    entity = context.entities.spawn();
    vi.clearAllMocks();
  });

  it('spawns stalkers when it cannot see the enemy and has slots', () => {
    SP_monster_widow(entity, context);
    entity.enemy = context.entities.spawn();
    entity.monsterinfo.attack_state = AttackState.Blind;

    entity.monsterinfo.attack!(entity, context.entities);

    // skill 2 gives four slots
    expect(M_SlotsLeft(entity)).toBe(4);
    const move = entity.monsterinfo.current_move!;
    expect(move.frames.length).toBe(18);

    // frame 9 is widow_spawn_check
    const spawnSpy = vi.spyOn(context.entities, 'spawn');
    move.frames[9]!.think!(entity, context.entities);
    expect(spawnSpy).toHaveBeenCalled();
  });
});

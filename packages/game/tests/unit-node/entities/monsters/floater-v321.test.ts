import { describe, expect, it } from 'vitest';
import { createTestContext } from '@quake2ts/test-utils';
import { SP_monster_floater } from '../../../../src/entities/monsters/floater.js';
import { AIFlags } from '../../../../src/ai/constants.js';

// m_float.c/m_float.h: floater_move_run shares stand1's animation range, but has
// its own ai_run actions; v3.21 bounds max out at 32 rather than rerelease's 48.
describe('v3.21 floater movement tables and bounds', () => {
  it('keeps the classic run range and collision height when acquiring a target', () => {
    const context = createTestContext({ seed: 321 });
    Object.defineProperty(context.entities, 'ruleset', { value: 'v321' });
    const floater = context.entities.spawn();
    SP_monster_floater(floater, context);
    expect(floater.mins).toEqual({ x: -24, y: -24, z: -24 });
    expect(floater.maxs).toEqual({ x: 24, y: 24, z: 32 });

    floater.enemy = context.entities.spawn();
    floater.enemy.health = 100;
    floater.monsterinfo.run?.(floater);
    const move = floater.monsterinfo.current_move;
    expect(move?.firstframe).toBe(144);
    expect(move?.lastframe).toBe(195);
    expect(move?.frames).toHaveLength(52);
    expect(move?.frames.every((frame) => frame.dist === 13)).toBe(true);

    floater.monsterinfo.aiflags |= AIFlags.StandGround;
    floater.monsterinfo.run?.(floater);
    expect(floater.monsterinfo.current_move?.firstframe).toBe(144);
    expect(floater.monsterinfo.current_move?.frames.every((frame) => frame.dist === 0)).toBe(true);
  });

  it('retains the rerelease floater defaults', () => {
    const context = createTestContext({ seed: 321 });
    Object.defineProperty(context.entities, 'ruleset', { value: 'rerelease' });
    const floater = context.entities.spawn();
    SP_monster_floater(floater, context);
    expect(floater.maxs.z).toBe(48);

    floater.enemy = context.entities.spawn();
    floater.enemy.health = 100;
    floater.monsterinfo.run?.(floater);
    expect(floater.monsterinfo.current_move?.firstframe).toBe(144);
    expect(floater.monsterinfo.current_move?.lastframe).toBe(195);
  });
});

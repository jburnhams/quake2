import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SP_monster_mutant } from '../../../../src/entities/monsters/mutant.js';
import { EntitySystem } from '../../../../src/entities/system.js';
import { Entity, MoveType, Solid, DeadFlag } from '../../../../src/entities/entity.js';
import { AttackState } from '../../../../src/ai/constants.js';
import { createTestContext, createMonsterEntityFactory, createEntityFactory } from '@quake2ts/test-utils';

describe('monster_mutant', () => {
  let mutant: Entity;
  let mockContext: any;

  beforeEach(() => {
    vi.clearAllMocks();
    mockContext = createTestContext();
    mutant = createMonsterEntityFactory('monster_mutant', {
        timestamp: 10
    });
    SP_monster_mutant(mutant, mockContext);
  });

  it('initializes with correct properties', () => {
    expect(mutant.classname).toBe('monster_mutant');
    expect(mutant.model).toBe('models/monsters/mutant/tris.md2');
    expect(mutant.health).toBe(300);
    expect(mutant.movetype).toBe(MoveType.Step);
    expect(mutant.solid).toBe(Solid.BoundingBox);
    expect(mutant.takedamage).toBe(true);
  });

  it('handles pain correctly', () => {
    mutant.health = 300;
    mutant.pain_debounce_time = 0;
    const painCallback = mutant.pain!;

    painCallback(mutant, null, 0, 10);

    expect(mutant.pain_debounce_time).toBeGreaterThan(0);

    mutant.health = 100;
    mutant.monsterinfo.setskin!(mutant);
    expect(mutant.skin).toBe(1);
  });

  it('handles death correctly', () => {
    const dieCallback = mutant.die!;
    mutant.health = 0;

    dieCallback(mutant, null, null, 10, { x: 0, y: 0, z: 0 });

    expect(mutant.deadflag).toBe(DeadFlag.Dead);
    // the rerelease's corpse stays solid until it shrinks
    expect(mutant.solid).toBe(Solid.BoundingBox);
  });

  it('jumps as its missile attack and claws as its melee', () => {
    const sys = mockContext.entities as unknown as EntitySystem;
    mutant.monsterinfo.attack!(mutant, sys);
    expect(mutant.monsterinfo.current_move?.firstframe).toBe(0); // FRAME_attack01
    mutant.monsterinfo.melee!(mutant, sys);
    expect(mutant.monsterinfo.current_move?.firstframe).toBe(8); // FRAME_attack09
  });

  it('checkattack picks melee for touching boxes and a jump to close a gap', () => {
    const sys = mockContext.entities as unknown as EntitySystem;
    const box = { min: -16, max: 16 };
    const at = (x: number) =>
      createEntityFactory({
        index: 2,
        health: 100,
        origin: { x, y: 0, z: 0 },
        absmin: { x: x + box.min, y: box.min, z: -24 },
        absmax: { x: x + box.max, y: box.max, z: 32 },
      });
    mutant.origin = { x: 0, y: 0, z: 0 };
    mutant.absmin = { x: -18, y: -18, z: -24 };
    mutant.absmax = { x: 18, y: 18, z: 30 };

    mutant.enemy = at(40);
    expect(mutant.monsterinfo.checkattack!(mutant, sys)).toBe(true);
    expect(mutant.monsterinfo.attack_state).toBe(AttackState.Melee);

    mutant.enemy = at(200);
    vi.spyOn(mockContext.entities.rng, 'irandom').mockReturnValue(0);
    mutant.monsterinfo.attack_finished = -1;
    expect(mutant.monsterinfo.checkattack!(mutant, sys)).toBe(true);
    expect(mutant.monsterinfo.attack_state).toBe(AttackState.Missile);
  });
});

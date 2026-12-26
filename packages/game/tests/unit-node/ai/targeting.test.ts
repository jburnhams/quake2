import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ai_checkattack } from '../../../src/ai/targeting.js';
import { M_CheckAttack_Base, ai_walk } from '../../../src/ai/g_ai.js';
import { Entity } from '../../../src/entities/entity.js';
import { EntityFlags } from '../../../src/entities/enums.js';
import { EntitySystem } from '../../../src/entities/system.js';
import { AttackState } from '../../../src/ai/constants.js';
import { createTestContext, createMonsterEntityFactory, createPlayerEntityFactory, spawnEntity, createMonsterInfoFactory } from '@quake2ts/test-utils';

describe('ai_checkattack', () => {
  let context: EntitySystem;
  let self: Entity;
  let enemy: Entity;

  beforeEach(() => {
    const testCtx = createTestContext();
    context = testCtx.entities;

    // Use factory to create monster with simplified monsterinfo override
    self = spawnEntity(context, createMonsterEntityFactory('monster_test', {
        origin: { x: 0, y: 0, z: 0 },
        monsterinfo: createMonsterInfoFactory({
            checkattack: vi.fn(() => true),
            attack_state: AttackState.Straight
        })
    }));

    // Use factory to create player enemy
    enemy = spawnEntity(context, createPlayerEntityFactory({
        origin: { x: 100, y: 0, z: 0 }
    }));

    self.enemy = enemy;
  });

  it('with no enemy, stands the monster and reports that it acted', () => {
    // g_ai.cpp: hesDeadJim with no movetarget holds the stand and returns true.
    self.enemy = null;
    expect(ai_checkattack(self, 0, context)).toBe(true);
  });

  it('should call monsterinfo.checkattack if present', () => {
    ai_checkattack(self, 0, context);
    expect(self.monsterinfo.checkattack).toHaveBeenCalled();
  });

  it('should return true if checkattack returns true', () => {
      expect(ai_checkattack(self, 0, context)).toBe(true);
  });

  it('should return false if checkattack returns false', () => {
      self.monsterinfo.checkattack = vi.fn(() => false);
      expect(ai_checkattack(self, 0, context)).toBe(false);
  });

  it('ai_walk rounds idle_time to exact milliseconds so search does not fire early', () => {
    self.enemy = null;
    enemy.inUse = false;
    const search = vi.fn();
    self.monsterinfo.search = search;
    self.monsterinfo.idle_time = 0;
    context.timeSeconds = 0.1;
    vi.spyOn(context.rng, 'randomTimeRange').mockReturnValue(700);

    ai_walk(self, 0, context);
    expect(self.monsterinfo.idle_time).toBe(0.8);

    context.timeSeconds = 0.8;
    ai_walk(self, 0, context);
    expect(search).not.toHaveBeenCalled();
  });

  it('M_CheckAttack_Base rounds strafe_check_time to exact milliseconds', () => {
    self.flags |= EntityFlags.Fly;
    self.monsterinfo.attack = vi.fn();
    self.monsterinfo.attack_state = AttackState.Straight;
    self.monsterinfo.attack_finished = 0;
    self.monsterinfo.strafe_check_time = 0;
    enemy.origin = { x: 200, y: 0, z: 0 };
    enemy.absmin = { x: 184, y: -16, z: -24 };
    enemy.absmax = { x: 216, y: 16, z: 32 };
    enemy.health = 100;
    context.timeSeconds = 0.1;

    vi.spyOn(context, 'trace').mockReturnValue({ ent: enemy, fraction: 1 } as any);
    vi.spyOn(context.rng, 'frandom').mockReturnValue(0.1);
    vi.spyOn(context.rng, 'randomTimeRange').mockReturnValue(2200);

    M_CheckAttack_Base(self, context, 0, 0, 0, 0, 0, 1);
    expect(self.monsterinfo.attack_state).toBe(AttackState.Sliding);
    expect(self.monsterinfo.strafe_check_time).toBe(2.3);
  });
});

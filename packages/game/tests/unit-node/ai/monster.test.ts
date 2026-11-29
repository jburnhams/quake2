import { describe, it, expect, vi, beforeEach } from 'vitest';
import { EntitySystem } from '../../../src/entities/system.js';
import { createDefaultSpawnRegistry } from '../../../src/entities/spawn.js';
import { createTestContext, createMonsterEntityFactory, spawnEntity, createMonsterMoveFactory, createMonsterInfoFactory } from '@quake2ts/test-utils';
import { monster_think, monsterThinkFor } from '../../../src/ai/monster.js';
import { RenderFx } from '@quake2ts/shared';
import { Entity } from '../../../src/entities/entity.js';

describe('Monster AI - Soldier', () => {
  let system: EntitySystem;
  let registry: any;
  let testContext: ReturnType<typeof createTestContext>;

  beforeEach(() => {
    testContext = createTestContext();
    system = testContext.entities;

    vi.spyOn(testContext.engine, 'modelIndex').mockReturnValue(1);
    registry = createDefaultSpawnRegistry(testContext.engine);

    // targetAwareness mocks are now provided by createTestContext in test-utils
  });

  it('spawns a soldier with default state', () => {
    const soldier = system.spawn();
    soldier.classname = 'monster_soldier';
    const spawnFunc = registry.get('monster_soldier');
    expect(spawnFunc).toBeDefined();

    spawnFunc(soldier, testContext);

    // the shotgun soldier (SP_monster_soldier)
    expect(soldier.health).toBe(30);
    expect(soldier.max_health).toBe(30);
    expect(soldier.classname).toBe('monster_soldier');
    // standing, on a random frame of the stand (monster_start)
    const move = soldier.monsterinfo.current_move!;
    expect(move).toBeDefined();
    expect(soldier.frame).toBeGreaterThanOrEqual(move.firstframe);
    expect(soldier.frame).toBeLessThanOrEqual(move.lastframe);
  });

  it('advances frames in think', () => {
    const soldier = system.spawn();
    soldier.classname = 'monster_soldier';
    const spawnFunc = registry.get('monster_soldier');

    spawnFunc(soldier, testContext);

    system.beginFrame(1.0);
    const move = soldier.monsterinfo.current_move!;
    soldier.frame = move.firstframe;

    // The spawn's own think is walkmonster_start_go; monster_think animates once it has run.
    soldier.think = monsterThinkFor(system);
    monster_think(soldier, system);

    expect(soldier.frame).toBe(move.firstframe + 1);
    expect(soldier.nextthink).toBeGreaterThan(soldier.timestamp);
  });

  it('loops animation', () => {
    const soldier = system.spawn();
    soldier.classname = 'monster_soldier';
    const spawnFunc = registry.get('monster_soldier');
    spawnFunc(soldier, testContext);

    const move = soldier.monsterinfo.current_move!;
    expect(move).toBeDefined();

    // Set frame to last frame, and keep it standing (ai_stand walks off once pausetime passes)
    soldier.frame = move.lastframe;
    soldier.monsterinfo.pausetime = Number.MAX_SAFE_INTEGER;

    // M_MoveFrame: the frame after the last runs the move's endfunc (soldier_stand may pick
    // another stand) and wraps to the first, and frames step at 10 Hz however often the monster thinks.
    soldier.think = monsterThinkFor(system);
    system.beginFrame(1.0);
    monster_think(soldier, system);
    const next = soldier.monsterinfo.current_move!;
    expect(soldier.frame).toBe(next.firstframe);

    system.beginFrame(1.025);
    monster_think(soldier, system);
    expect(soldier.frame).toBe(next.firstframe);

    system.beginFrame(1.1);
    monster_think(soldier, system);
    expect(soldier.frame).toBe(next.firstframe + 1);
  });
});

describe('monster_think (Freeze Logic)', () => {
  let context: EntitySystem;
  let entity: Entity;

  beforeEach(() => {
    const testContext = createTestContext();
    context = testContext.entities;
    // targetAwareness mocks are now provided by createTestContext

    const monsterData = createMonsterEntityFactory('monster_soldier', {
      monsterinfo: createMonsterInfoFactory({
        current_move: createMonsterMoveFactory({
          firstframe: 0,
          lastframe: 10,
          frames: Array(11).fill({}),
          endfunc: null
        }),
        aiflags: 0,
        nextframe: 0,
        scale: 1,
        stand: null,
        walk: null,
        run: null,
        dodge: null,
        attack: null,
        melee: null,
        sight: null,
        idle: null,
        checkattack: null,
        search: null,
        pausetime: 0,
        attack_finished: 0,
        saved_goal: null,
        last_sighting: { x: 0, y: 0, z: 0 },
        trail_time: 0,
        viewheight: 0,
        allow_spawn: null,
        freeze_time: 0
      }),
      frame: 0,
      renderfx: 0,
      inUse: true
    });

    entity = spawnEntity(context, monsterData);
    entity.think = monsterThinkFor(context);
  });

  it('should apply freeze effect and stop animation when frozen', () => {
    context.timeSeconds = 10;
    entity.monsterinfo!.freeze_time = 15;

    monster_think(entity, context);

    expect((entity.renderfx & RenderFx.ShellBlue)).toBeTruthy();
    expect((entity.renderfx & RenderFx.ShellGreen)).toBeTruthy();
    expect(entity.frame).toBe(0);
    expect(entity.nextthink).toBeGreaterThan(context.timeSeconds);
  });

  it('should clear freeze effect when timer expires', () => {
    context.timeSeconds = 20;
    entity.monsterinfo!.freeze_time = 15;
    entity.renderfx = RenderFx.ShellBlue | RenderFx.ShellGreen;

    monster_think(entity, context);

    expect((entity.renderfx & RenderFx.ShellBlue)).toBeFalsy();
    expect((entity.renderfx & RenderFx.ShellGreen)).toBeFalsy();
    expect(entity.frame).toBe(1);
    expect(entity.monsterinfo!.freeze_time).toBe(0);
  });
});

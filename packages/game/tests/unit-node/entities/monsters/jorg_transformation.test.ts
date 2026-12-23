import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SP_monster_jorg } from '../../../../src/entities/monsters/jorg.js';
import { SP_monster_makron } from '../../../../src/entities/monsters/makron.js';
import { Entity, MoveType, Solid, EntityFlags, DeadFlag } from '../../../../src/entities/entity.js';
import { createTestContext, createEntity } from '@quake2ts/test-utils';

describe('monster_jorg transformation', () => {
  let context: any;
  let jorg: Entity;
  let player: Entity;

  beforeEach(() => {
    context = createTestContext();
    context.health_multiplier = 1;
    jorg = context.entities.spawn();
    jorg.origin = { x: 100, y: 100, z: 0 };
    jorg.angles = { x: 0, y: 90, z: 0 };

    player = createEntity();
    player.origin = { x: 200, y: 200, z: 0 };
    player.health = 100; // Player must be alive
    player.inUse = true;
    jorg.enemy = player;

    SP_monster_jorg(jorg, context);
  });

  it('spawns makron on death sequence end', () => {
    // Trigger death
    jorg.die!(jorg, null, null, 1000, { x: 0, y: 0, z: 0 }, 0);

    expect(jorg.deadflag).toBe(DeadFlag.Dead);
    const deathMove = jorg.monsterinfo.current_move;
    expect(deathMove).toBeDefined();

    // jorg_dead, the death move's end, tosses the makron
    const spawnedEntities: Entity[] = [];
    const originalSpawn = context.entities.spawn.bind(context.entities);
    context.entities.spawn = () => {
        const e = originalSpawn();
        spawnedEntities.push(e);
        return e;
    };

    deathMove!.endfunc!(jorg, context.entities);

    expect(spawnedEntities.length).toBeGreaterThan(0);
    const makron = spawnedEntities.find((e) => e.classname === 'monster_makron')!;
    expect(makron.health).toBe(3000);
    // thrown at its enemy
    expect(makron.velocity.z).toBeGreaterThan(0);
    expect(makron.enemy).toBe(player);
  });
});

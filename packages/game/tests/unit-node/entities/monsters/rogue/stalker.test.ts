import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SP_monster_stalker } from '../../../../../src/entities/monsters/rogue/stalker.js';
import { createTestContext } from '@quake2ts/test-utils';
import { Entity, MoveType, Solid, DeadFlag } from '../../../../../src/entities/entity.js';
import { RenderFx } from '@quake2ts/shared';

describe('monster_stalker', () => {
  let context: any;
  let entity: Entity;
  let enemy: Entity;

  beforeEach(() => {
    context = createTestContext();
    context.health_multiplier = 1.0;
    entity = context.entities.spawn();
    enemy = context.entities.spawn();
    enemy.health = 100;
    entity.enemy = enemy;
    vi.clearAllMocks();
  });

  it('should spawn with correct initial state', () => {
    SP_monster_stalker(entity, context);

    expect(entity.health).toBe(250);
    expect(entity.max_health).toBe(250);
    expect(entity.mass).toBe(250);
    expect(entity.movetype).toBe(MoveType.Step);
    expect(entity.solid).toBe(Solid.BoundingBox);
    expect(entity.mins).toEqual({ x: -28, y: -28, z: -18 });
    expect(entity.maxs).toEqual({ x: 28, y: 28, z: 18 });
  });

  it('should start on ceiling if spawnflag is set', () => {
    const SPAWNFLAG_STALKER_ONROOF = 8;
    entity.spawnflags = SPAWNFLAG_STALKER_ONROOF;

    SP_monster_stalker(entity, context);

    expect(entity.angles.z).toBe(180);
    expect(entity.gravityVector).toEqual({ x: 0, y: 0, z: 1 });
  });

  it('should precache all six stalker gib models and set gib_health', () => {
    SP_monster_stalker(entity, context);

    expect(entity.gib_health).toBe(-50);
    expect(context.entities.modelIndex).toHaveBeenCalledWith('models/monsters/stalker/gibs/bodya.md2');
    expect(context.entities.modelIndex).toHaveBeenCalledWith('models/monsters/stalker/gibs/bodyb.md2');
    expect(context.entities.modelIndex).toHaveBeenCalledWith('models/monsters/stalker/gibs/claw.md2');
    expect(context.entities.modelIndex).toHaveBeenCalledWith('models/monsters/stalker/gibs/foot.md2');
    expect(context.entities.modelIndex).toHaveBeenCalledWith('models/monsters/stalker/gibs/head.md2');
    expect(context.entities.modelIndex).toHaveBeenCalledWith('models/monsters/stalker/gibs/leg.md2');
  });

  it('should have pain and die callbacks', () => {
    SP_monster_stalker(entity, context);
    expect(entity.pain).toBeDefined();
    expect(entity.die).toBeDefined();
  });

  it('should set skin based on health', () => {
    SP_monster_stalker(entity, context);
    expect(entity.monsterinfo.setskin).toBeDefined();

    entity.health = 10;
    entity.monsterinfo.setskin!(entity);
    expect(entity.skin).toBe(1); // Damaged skin

    entity.health = 250;
    entity.monsterinfo.setskin!(entity);
    expect(entity.skin).toBe(0); // Normal skin
  });

  it('should not set RenderFx.Translucent (matches Rogue rerelease m_rogue_stalker.cpp)', () => {
    SP_monster_stalker(entity, context);
    expect(entity.renderfx & RenderFx.Translucent).toBeFalsy();

    entity.monsterinfo.stand!(entity, context.entities);
    expect(entity.renderfx & RenderFx.Translucent).toBeFalsy();

    entity.monsterinfo.walk!(entity, context.entities);
    expect(entity.renderfx & RenderFx.Translucent).toBeFalsy();

    entity.monsterinfo.run!(entity, context.entities);
    expect(entity.renderfx & RenderFx.Translucent).toBeFalsy();

    entity.monsterinfo.attack!(entity, context.entities);
    expect(entity.renderfx & RenderFx.Translucent).toBeFalsy();

    entity.monsterinfo.melee!(entity, context.entities);
    expect(entity.renderfx & RenderFx.Translucent).toBeFalsy();
  });
});

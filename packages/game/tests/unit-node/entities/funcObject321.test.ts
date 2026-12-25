import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MASK_MONSTERSOLID, ZERO_VEC3 } from '@quake2ts/shared';
import { createEntityFactory, createTestContext } from '@quake2ts/test-utils';
import { SP_func_object } from '../../../src/entities/misc.js';
import { Entity, MoveType, Solid } from '../../../src/entities/entity.js';
import { MASK_MONSTERSOLID_321 } from '../../../src/ai/m_move321.js';
import { T_Damage } from '../../../src/combat/damage.js';
import { DamageMod } from '../../../src/combat/damageMods.js';

vi.mock('../../../src/combat/damage.js', () => ({
  T_Damage: vi.fn(),
}));

describe('SP_func_object v3.21', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('releases at 0.2s and uses MASK_MONSTERSOLID_321 in v3.21', () => {
    const context = createTestContext();
    context.entities.ruleset = 'v321';
    context.entities.timeSeconds = 1.5;

    const entity = createEntityFactory({
      number: 1,
      classname: 'func_object',
      mins: { x: 0, y: 0, z: 0 },
      maxs: { x: 16, y: 16, z: 16 },
    });

    SP_func_object(entity, context);

    expect(context.entities.scheduleThink).toHaveBeenCalledWith(entity, 1.7);
    expect(entity.clipmask).toBe(MASK_MONSTERSOLID_321);
  });

  it('uses 0.05s (20_hz) release and rerelease MASK_MONSTERSOLID outside v3.21', () => {
    const context = createTestContext();
    context.entities.ruleset = 'rerelease';
    context.entities.timeSeconds = 1.5;

    const entity = createEntityFactory({
      number: 1,
      classname: 'func_object',
      mins: { x: 0, y: 0, z: 0 },
      maxs: { x: 16, y: 16, z: 16 },
    });

    SP_func_object(entity, context);

    expect(context.entities.scheduleThink).toHaveBeenCalledWith(entity, 1.55);
    expect(entity.clipmask).toBe(MASK_MONSTERSOLID);
  });

  it('calls killBox before releasing on trigger use in v3.21', () => {
    const context = createTestContext();
    context.entities.ruleset = 'v321';

    const entity = createEntityFactory({
      number: 1,
      classname: 'func_object',
      spawnflags: 1,
      mins: { x: 0, y: 0, z: 0 },
      maxs: { x: 16, y: 16, z: 16 },
    });

    let movetypeDuringKillBox: MoveType | undefined;
    (context.entities.killBox as ReturnType<typeof vi.fn>).mockImplementation((ent: Entity) => {
      movetypeDuringKillBox = ent.movetype;
    });

    SP_func_object(entity, context);
    entity.use?.(entity, null, null);

    expect(entity.solid).toBe(Solid.Bsp);
    expect(context.entities.killBox).toHaveBeenCalledWith(entity);
    expect(movetypeDuringKillBox).toBe(MoveType.Push);
    expect(entity.movetype).toBe(MoveType.Toss);
  });

  it('ignores touch without a plane and crushes with ZERO_VEC3/self.origin in v3.21', () => {
    const context = createTestContext();
    context.entities.ruleset = 'v321';

    const entity = createEntityFactory({
      number: 1,
      classname: 'func_object',
      origin: { x: 12, y: 34, z: 56 },
      mins: { x: -8, y: -8, z: -8 },
      maxs: { x: 8, y: 8, z: 8 },
    });

    SP_func_object(entity, context);
    entity.think?.(entity, context.entities);

    const other = new Entity(2);
    other.takedamage = true;

    entity.touch?.(entity, other, undefined, undefined);
    expect(T_Damage).not.toHaveBeenCalled();

    entity.touch?.(entity, other, null, undefined);
    expect(T_Damage).not.toHaveBeenCalled();

    entity.touch?.(entity, other, { normal: { x: 0, y: 0, z: 1 } }, undefined);
    expect(T_Damage).toHaveBeenCalledTimes(1);
    const args = (T_Damage as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(args[0]).toBe(other);
    expect(args[1]).toBe(entity);
    expect(args[2]).toBe(entity);
    expect(args[3]).toEqual(ZERO_VEC3);
    expect(args[4]).toEqual({ x: 12, y: 34, z: 56 });
    expect(args[5]).toEqual(ZERO_VEC3);
    expect(args[6]).toBe(100);
    expect(args[9]).toBe(DamageMod.CRUSH);
  });
});

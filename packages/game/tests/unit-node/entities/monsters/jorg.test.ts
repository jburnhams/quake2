import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SP_monster_jorg, registerJorgSpawns } from '../../../../src/entities/monsters/jorg.js';
import { Entity, MoveType, Solid, DeadFlag } from '../../../../src/entities/entity.js';
import { EntitySystem } from '../../../../src/entities/system.js';
import { ServerCommand } from '@quake2ts/shared';
import { MZ2 } from '../../../../src/entities/monsters/flash.js';
import { createTestContext } from '@quake2ts/test-utils';
import { SpawnRegistry } from '../../../../src/entities/spawn.js';

describe('monster_jorg', () => {
  let system: EntitySystem;
  let context: any;

  beforeEach(() => {
    vi.clearAllMocks();
    const testContext = createTestContext();
    system = testContext.entities as unknown as EntitySystem;
    context = testContext;
  });

  it('registers spawn function', () => {
    const registry = new SpawnRegistry();
    registerJorgSpawns(registry);
    expect(registry.get('monster_jorg')).toBe(SP_monster_jorg);
  });

  it('spawns with correct properties', () => {
    const ent = system.spawn();
    SP_monster_jorg(ent, context);

    expect(ent.classname).toBe('monster_jorg');
    expect(ent.model).toBe('models/monsters/boss3/jorg/tris.md2');
    expect(ent.health).toBe(8000);
    expect(ent.max_health).toBe(8000);
    expect(ent.mass).toBe(1000);
    expect(ent.solid).toBe(Solid.BoundingBox);
    expect(ent.movetype).toBe(MoveType.Step);
    expect(ent.viewheight).toBe(132); // monster_start: maxs.z - 8
    expect(ent.takedamage).toBe(true);
  });

  it('enters stand state after spawn', () => {
    const ent = system.spawn();
    SP_monster_jorg(ent, context);

    expect(ent.monsterinfo.current_move).toBeDefined();
    // FRAME_stand01..FRAME_stand51
    expect(ent.monsterinfo.current_move?.firstframe).toBe(112);
    expect(ent.monsterinfo.current_move?.lastframe).toBe(162);
  });

  it('handles pain correctly', () => {
    const ent = system.spawn();
    SP_monster_jorg(ent, context);
    vi.spyOn(system.rng, 'frandom').mockReturnValue(0.9); // past the low-damage shrug

    ent.pain!(ent, system.world, 0, 51, 0);

    // FRAME_pain201
    expect(ent.monsterinfo.current_move?.firstframe).toBe(84);
  });

  it('changes skin when health is low', () => {
    const ent = system.spawn();
    SP_monster_jorg(ent, context);
    ent.health = 3999;

    ent.monsterinfo.setskin!(ent);

    expect(ent.skin).toBe(1);
  });

  it('handles death correctly', () => {
    const ent = system.spawn();
    SP_monster_jorg(ent, context);

    ent.die!(ent, system.world, system.world, 8100, { x: 0, y: 0, z: 0 }, 0);

    expect(ent.deadflag).toBe(DeadFlag.Dead);
    expect(ent.takedamage).toBe(false);
    expect(ent.monsterinfo.current_move?.firstframe).toBe(31);
  });

  const attackWith = (roll: number) => {
    const ent = system.spawn();
    SP_monster_jorg(ent, context);
    const enemy = system.spawn();
    enemy.health = 100;
    enemy.origin = { x: 100, y: 0, z: 0 };
    ent.enemy = enemy;
    vi.spyOn(system.rng, 'frandom').mockReturnValue(roll);
    const sound = vi.spyOn(system, 'sound');
    ent.monsterinfo.attack!(ent, system);
    return { ent, sound };
  };

  it('winds up the machineguns, then fires both each frame', () => {
    const { ent } = attackWith(0);
    const start = ent.monsterinfo.current_move!;
    expect(start.firstframe).toBe(0); // FRAME_attak101

    start.endfunc!(ent, system);
    const loop = ent.monsterinfo.current_move!;
    expect(loop.firstframe).toBe(8); // FRAME_attak109

    const multicast = vi.spyOn(system, 'multicast');
    loop.frames[0]!.think!(ent, system);
    expect(multicast.mock.calls.filter((c) => c[2] === ServerCommand.muzzleflash2).map((c) => c[4])).toEqual([MZ2.JORG_MACHINEGUN_L1, MZ2.JORG_MACHINEGUN_R1]);
  });

  it('fires the BFG on the seventh frame of its second attack', () => {
    const { ent, sound } = attackWith(0.9);
    const move = ent.monsterinfo.current_move!;
    expect(move.firstframe).toBe(18); // FRAME_attak201

    move.frames[6]!.think!(ent, system);
    expect(sound).toHaveBeenCalledWith(ent, 1, 'makron/bfg_fire.wav', 1, 1, 0);
  });
});

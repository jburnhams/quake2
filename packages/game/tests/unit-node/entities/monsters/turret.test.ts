import { describe, it, expect, vi, beforeEach } from 'vitest';
import { registerTurretSpawns } from '../../../../src/entities/monsters/turret.js';
import { Entity, EntityFlags, MoveType, Solid } from '../../../../src/entities/entity.js';
import { SpawnRegistry } from '../../../../src/entities/spawn.js';
import { EntitySystem } from '../../../../src/entities/system.js';
import { monster_fire_blaster } from '../../../../src/entities/monsters/support.js';
import { createTestContext, createSpawnRegistry } from '@quake2ts/test-utils';

// Mock dependencies
vi.mock('../../../../src/entities/monsters/support.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../src/entities/monsters/support.js')>()),
  monster_fire_blaster: vi.fn(),
}));

describe('monster_turret', () => {
  let sys: EntitySystem;
  let context: ReturnType<typeof createTestContext>;
  let turret: Entity;
  let spawnRegistry: SpawnRegistry;

  beforeEach(async () => {
    vi.clearAllMocks();
    context = await createTestContext();
    sys = context.entities;

    turret = sys.spawn();
    // Re-create spawn registry using helper if we can, or mock it better
    spawnRegistry = createSpawnRegistry(context);

    // If createSpawnRegistry relies on real implementation we might need to mock register
    vi.spyOn(spawnRegistry, 'register');
  });

  it('registerTurretSpawns registers monster_turret', () => {
    registerTurretSpawns(spawnRegistry);
    expect(spawnRegistry.register).toHaveBeenCalledWith('monster_turret', expect.any(Function));
  });

  it('SP_monster_turret sets default properties', () => {
    registerTurretSpawns(spawnRegistry);
    const spawnFn = (spawnRegistry.register as any).mock.calls[0][1];

    spawnFn(turret, context);

    expect(turret.model).toBe('models/monsters/turret/tris.md2');
    expect(turret.health).toBe(50);
    expect(turret.solid).toBe(Solid.BoundingBox);
    expect(turret.movetype).toBe(MoveType.None);
    expect(turret.monsterinfo.stand).toBeDefined();
    expect(turret.monsterinfo.attack).toBeDefined();
  });

  it('turret attack fires blaster', () => {
    registerTurretSpawns(spawnRegistry);
    const spawnFn = (spawnRegistry.register as any).mock.calls[0][1];
    spawnFn(turret, context);

    turret.enemy = sys.spawn();
    turret.enemy.origin = { x: 100, y: 0, z: 0 };
    turret.origin = { x: 0, y: 0, z: 0 };
    turret.frame = 8; // FRAME_run01 (ready to fire)

    turret.monsterinfo.attack!(turret, sys);
    const move = turret.monsterinfo.current_move;

    // Check frame 0 (FRAME_pow01 fires on first frame)
    const fireFn = move!.frames[0].think;
    expect(fireFn).toBeDefined();

    fireFn!(turret, sys);

    expect(monster_fire_blaster).toHaveBeenCalledWith(
        turret,
        expect.anything(),
        expect.anything(),
        8, // TURRET_BLASTER_DAMAGE
        800, // speed
        143, // MZ2_TURRET_BLASTER
        8, // EF_BLASTER
        sys
    );
  });

  it('wall unit spawns turretbase, counts total_monsters once, and activates on use without double-counting', () => {
    registerTurretSpawns(spawnRegistry);
    const spawnFn = (spawnRegistry.register as any).mock.calls[0][1];

    const level = (sys.level ?? {}) as { total_monsters?: number };
    level.total_monsters = 0;
    (sys as any).level = level;

    turret.spawnflags = 0x0080; // SPAWNFLAG_TURRET_WALL_UNIT
    turret.targetname = 'wall_turret_1';
    turret.angles = { x: 0, y: 180, z: 0 };

    spawnFn(turret, context);

    expect(turret.takedamage).toBe(false);
    expect(turret.flags & EntityFlags.TeamMaster).toBeTruthy();
    expect(turret.teammaster).toBe(turret);
    expect(turret.teamchain).toBeTruthy();
    expect(turret.teamchain!.flags & EntityFlags.TeamSlave).toBeTruthy();
    expect(turret.teamchain!.modelindex).toBe(sys.modelIndex('models/monsters/turretbase/tris.md2'));
    expect(level.total_monsters).toBe(1);
    expect(turret.use).toBeDefined();

    // Activating the wall unit starts Move_Calc on both turret and base
    turret.use!(turret, null, null);
    expect(turret.movetype).toBe(MoveType.Push);
    expect(turret.teamchain!.movetype).toBe(MoveType.Push);

    // Completing the move wakes the turret without incrementing total_monsters a second time
    const endfunc = (turret as any).moveinfo?.endfunc as ((e: Entity) => void) | undefined;
    expect(endfunc).toBeDefined();
    endfunc!(turret);
    expect(turret.takedamage).toBe(true);
    expect(turret.movetype).toBe(MoveType.None);
    expect(level.total_monsters).toBe(1);
  });

  it('wall unit without targetname frees itself immediately', () => {
    registerTurretSpawns(spawnRegistry);
    const spawnFn = (spawnRegistry.register as any).mock.calls[0][1];
    const freeSpy = vi.spyOn(sys, 'free');

    turret.spawnflags = 0x0080; // SPAWNFLAG_TURRET_WALL_UNIT
    turret.targetname = undefined;

    spawnFn(turret, context);
    expect(freeSpy).toHaveBeenCalledWith(turret);
  });
});

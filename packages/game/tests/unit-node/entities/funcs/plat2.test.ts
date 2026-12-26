import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Entity, MoveType, Solid, EntityFlags } from '../../../../src/entities/entity.js';
import { EntitySystem } from '../../../../src/entities/system.js';
import { registerFuncSpawns } from '../../../../src/entities/funcs.js';
import { SPAWNFLAG_PLAT2_START_ACTIVE } from '../../../../src/entities/doors.js';
import { createTestContext } from '@quake2ts/test-utils';
import { SpawnRegistry } from '../../../../src/entities/spawn.js';

describe('func_plat2', () => {
  let context: ReturnType<typeof createTestContext>;
  let sys: EntitySystem;
  let spawnRegistry: SpawnRegistry;
  let spawn: (classname: string) => Entity;

  beforeEach(async () => {
    context = createTestContext();
    sys = context.entities; // Correctly access entities system
    spawnRegistry = new SpawnRegistry();
    registerFuncSpawns(spawnRegistry);

    // We don't strictly need to set it on sys for unit testing the spawn function directly,
    // but it helps if internal logic uses sys.getSpawnFunction or similar.
    // sys.setSpawnRegistry(spawnRegistry); // Mocked function

    spawn = (classname) => {
      const ent = sys.spawn();
      ent.classname = classname;
      return ent;
    };
  });

  it('should spawn with correct defaults', () => {
    const ent = spawn('func_plat2');
    ent.angles = { x: 0, y: 0, z: 0 };
    ent.mins = { x: -16, y: -16, z: 0 };
    ent.maxs = { x: 16, y: 16, z: 16 };
    // size is calc'd by applyEntityKeyValues usually, but we set manually for test
    ent.size = { x: 32, y: 32, z: 16 };

    const spawnFunc = spawnRegistry.get('func_plat2');
    expect(spawnFunc).toBeDefined();
    if (spawnFunc) {
        spawnFunc(ent, context);
    }

    expect(ent.solid).toBe(Solid.Bsp);
    expect(ent.movetype).toBe(MoveType.Push);

    // func_plat2 specific defaults from C code
    // if (!ent->speed) ent->speed = 20; else ent->speed *= 0.1;
    // speed 20 -> 20. But logic says: if !speed, speed=20.
    // wait, existing func_plat defaults to 200. func_plat2 C code says 20.
    // And scaling: "speed overrides default 200". "speed" default 150 (comment) vs 20 (code).
    expect(ent.speed).toBe(20);

    expect(ent.accel).toBe(5);
    expect(ent.decel).toBe(5);
    // In C++ rerelease SP_func_plat2 (g_rogue_func.cpp), wait and lip are left at 0 by default
    expect(ent.wait).toBe(0);
    expect(ent.lip).toBe(0);
  });

  it('should create an internal trigger', () => {
    const ent = spawn('func_plat2');
    ent.angles = { x: 0, y: 0, z: 0 };
    ent.mins = { x: 0, y: 0, z: 0 };
    ent.maxs = { x: 32, y: 32, z: 32 };

    // Spy on spawn to capture trigger
    const spawnSpy = vi.spyOn(sys, 'spawn');

    const spawnFunc = spawnRegistry.get('func_plat2');
    if (spawnFunc) {
        spawnFunc(ent, context);
    }

    // Expect at least one extra spawn (the trigger)
    // Actually possibly 2 if bad_area logic runs? No, bad_area is spawned on move.
    // But plat_spawn_inside_trigger calls spawn.
    expect(spawnSpy).toHaveBeenCalled();

    // Check if a trigger was linked
    expect(sys.linkentity).toHaveBeenCalled();
  });

  it('should initialize state correctly', () => {
    const ent = spawn('func_plat2');
    ent.angles = { x: 0, y: 0, z: 0 };
    ent.mins = { x: 0, y: 0, z: 0 };
    ent.maxs = { x: 32, y: 32, z: 32 };
    ent.size = { x: 32, y: 32, z: 32 };
    ent.origin = { x: 0, y: 0, z: 100 };

    const spawnFunc = spawnRegistry.get('func_plat2');
    if (spawnFunc) {
        spawnFunc(ent, context);
    }

    // Default: starts at TOP (pos1), moves to BOTTOM (pos2)
    // Unless PLAT2_TOP flag is set, then default position is TOP?
    // C code: if(!(ent->spawnflags & PLAT2_TOP)) { VectorCopy(pos2, origin); state = STATE_BOTTOM; }
    // So by default (no flags), it starts at BOTTOM.

    expect(ent.moveinfo).toBeDefined();
    // 1 = Bottom (PlatState.Down)
    expect(ent.moveinfo?.state).toBe(1);

    // Check origin is at pos2 (bottom)
    // pos1 = 100. pos2 = 100 - (32 - 0) = 68 (lip defaults to 0 in SP_func_plat2).
    expect(ent.origin.z).toBeCloseTo(68);
  });

  it('starts active when targetname and PLAT2_START_ACTIVE are both set', () => {
    const ent = spawn('func_plat2');
    ent.targetname = 't_active';
    ent.spawnflags = SPAWNFLAG_PLAT2_START_ACTIVE;
    ent.mins = { x: 0, y: 0, z: 0 };
    ent.maxs = { x: 64, y: 64, z: 32 };
    ent.origin = { x: 0, y: 0, z: 100 };

    const spawnSpy = vi.spyOn(sys, 'spawn');
    spawnSpy.mockClear();
    spawnRegistry.get('func_plat2')?.(ent, context);

    expect(spawnSpy).toHaveBeenCalledTimes(1);
    expect(ent.moveinfo?.state).toBe(1); // STATE_BOTTOM
    expect(ent.origin.z).toBeCloseTo(68);
  });

  it('plat2_activate spawns inside trigger with lip=0 and sets middle looping sound', () => {
    vi.mocked(sys.soundIndex).mockImplementation((s: string) => (s === 'plats/pt1_mid.wav' ? 57 : 1));
    const ent = spawn('func_plat2');
    ent.targetname = 't_delayed';
    ent.lip = 24;
    ent.mins = { x: -32, y: -32, z: 0 };
    ent.maxs = { x: 32, y: 32, z: 64 };
    ent.origin = { x: 0, y: 0, z: 100 };

    spawnRegistry.get('func_plat2')?.(ent, context);
    expect(ent.moveinfo?.state).toBe(0); // STATE_TOP

    const spawnSpy = vi.spyOn(sys, 'spawn');
    spawnSpy.mockClear();
    ent.use?.(ent, null, null);

    expect(spawnSpy).toHaveBeenCalledTimes(1);
    const trigger = spawnSpy.mock.results[0]?.value as Entity;
    // lip = 0 at activation: tmax.z - (pos1.z - pos2.z + 0) = (64 + 8) - (64 - 24) = 32
    expect(trigger.mins.z).toBeCloseTo(32);
    expect(trigger.mins.x).toBeCloseTo(-17); // -32 + 25 - 10
    expect(trigger.maxs.x).toBeCloseTo(17); // 32 - 25 + 10
    expect(ent.sound).toBe(57);
  });

  it('plat2 going up spawns a centered bad_area danger zone', () => {
    sys.timeSeconds = 5;
    const ent = spawn('func_plat2');
    ent.mins = { x: -64, y: -64, z: 0 };
    ent.maxs = { x: 64, y: 64, z: 32 };
    ent.origin = { x: 0, y: 0, z: 100 };

    spawnRegistry.get('func_plat2')?.(ent, context);
    const trigger = sys.find((e) => e.solid === Solid.Trigger && e.enemy === ent)!;
    expect(trigger).toBeDefined();

    const player = sys.spawn();
    player.client = {} as any;
    player.health = 100;
    player.origin = { x: 0, y: 0, z: 200 };

    trigger.touch?.(trigger, player, null, null);
    expect(ent.think).toBeDefined();
    sys.timeSeconds = ent.nextthink;
    ent.think?.(ent, sys);

    const badArea = sys.find((e) => e.classname === 'bad_area' && e.owner === ent);
    expect(badArea).toBeDefined();
    // SpawnBadArea centers origin from mins/maxs (not left at {0,0,0})
    expect(badArea!.mins).toEqual({ x: -64, y: -64, z: -32 });
    expect(badArea!.maxs).toEqual({ x: 64, y: 64, z: 32 });
  });
});

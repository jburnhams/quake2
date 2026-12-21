/**
 * monster_start and SV_Physics_Step against the rerelease g_monster.cpp and g_phys.cpp, run
 * through the real entity frame loop over a flat floor at z = 0.
 */
import { describe, expect, it, vi } from 'vitest';
import { MASK_MONSTERSOLID, type Vec3 } from '@quake2ts/shared';
import { createDefaultSpawnRegistry, spawnEntitiesFromText } from '../../../src/entities/spawn.js';
import { EntitySystem } from '../../../src/entities/system.js';
import { Entity, EntityFlags, MoveType, ServerFlags, Solid } from '../../../src/entities/entity.js';
import { M_CheckGround, M_WorldEffects, M_droptofloor, flymonster_start, swimmonster_start, walkmonster_start } from '../../../src/ai/monsterStart.js';
import { physicsStep } from '../../../src/physics/step.js';
import { getClipMask } from '../../../src/physics/pusher.js';
import { MASK_MONSTERSOLID_321 } from '../../../src/ai/m_move321.js';

const FRAME = 0.025;

/** A world that is solid below z = 0 and empty above. */
function floorWorld(lump: string) {
  let entities!: EntitySystem;
  const trace = (start: Vec3, mins: Vec3 | null, _maxs: Vec3 | null, end: Vec3) => {
    const bottom = mins?.z ?? 0;
    const s = start.z + bottom;
    const e = end.z + bottom;
    const hit = (fraction: number) => ({
      allsolid: false,
      startsolid: false,
      fraction,
      endpos: {
        x: start.x + (end.x - start.x) * fraction,
        y: start.y + (end.y - start.y) * fraction,
        z: start.z + (end.z - start.z) * fraction,
      },
      plane: fraction < 1 ? { normal: { x: 0, y: 0, z: 1 }, dist: 0, type: 2, signbits: 0 } : null,
      surfaceFlags: 0,
      contents: fraction < 1 ? 1 : 0,
      ent: fraction < 1 ? entities.world : null,
    });
    if (s < 0) return { ...hit(0), startsolid: true, allsolid: e < 0 };
    if (e >= 0) return hit(1);
    return hit(s / (s - e));
  };
  const engine = { sound: vi.fn(), centerprintf: vi.fn(), modelIndex: () => 1 } as any;
  entities = new EntitySystem(engine, { trace, pointcontents: () => 0 } as any, { x: 0, y: 0, z: -800 }, 1024);
  const spawned = spawnEntitiesFromText(lump, { registry: createDefaultSpawnRegistry(engine), entities });
  let time = 0;
  const run = (seconds: number) => {
    for (let i = 0; i < Math.round(seconds / FRAME); i++) {
      time += FRAME;
      entities.beginFrame(time);
      entities.runFrame();
    }
  };
  return { entities, spawned, run };
}

describe('monster_start', () => {
  it('uses the existing classic monster mask without rerelease player contents in v3.21', () => {
    const monster = new Entity(499);
    monster.svflags = ServerFlags.Monster;
    monster.solid = Solid.BoundingBox;
    monster.clipmask = MASK_MONSTERSOLID_321;
    expect(getClipMask(monster)).toBe(0x02020003);
  });

  it('marks a monster as one, with the monster clip mask, and drops it to the floor a frame later', () => {
    const { spawned, run } = floorWorld('{ "classname" "monster_soldier" "origin" "0 0 100" }');
    const m = spawned[0];
    expect(m.svflags & ServerFlags.Monster).toBeTruthy();
    expect(m.clipmask).toBe(MASK_MONSTERSOLID);
    expect(m.takedamage).toBe(true);
    expect(m.origin.z).toBe(100);

    run(FRAME); // walkmonster_start_go: M_droptofloor
    expect(m.origin.z).toBeCloseTo(-m.mins.z, 3);
    expect(m.groundentity).not.toBeNull();
    expect(m.yaw_speed).toBe(20);

    // And stays there, thinking.
    run(2);
    expect(m.origin.z).toBeCloseTo(-m.mins.z, 3);
    expect(m.velocity.z).toBe(0);
    expect(m.nextthink).toBeGreaterThan(0);
  });

  it('a trigger-spawned monster stays hidden and out of the world until used', () => {
    const { spawned, run } = floorWorld('{ "classname" "monster_soldier" "origin" "0 0 100" "spawnflags" "2" "targetname" "s1" }');
    const m = spawned[0];
    run(0.1);
    expect(m.solid).toBe(Solid.Not);
    expect(m.movetype).toBe(MoveType.None);
    expect(m.svflags & ServerFlags.NoClient).toBeTruthy();
    m.use!(m, null, null);
    run(0.1);
    expect(m.solid).toBe(Solid.BoundingBox);
    expect(m.movetype).toBe(MoveType.Step);
    expect(m.origin.z).toBeCloseTo(-m.mins.z, 3);
  });

  it('a monster spawned dead plays its death move through and rests as a corpse', () => {
    const { spawned, run } = floorWorld('{ "classname" "monster_soldier" "origin" "0 0 100" "spawnflags" "65536" }');
    const m = spawned[0];
    run(FRAME);
    expect(m.health).toBeLessThanOrEqual(0);
    const move = m.monsterinfo.current_move!;
    expect(m.frame).toBe(move.lastframe);
    expect(m.monsterinfo.aiflags & (1 << 26)).toBe(0); // never AI_SPAWNED_ALIVE
  });

  it('flying monsters are not dropped and get FL_FLY', () => {
    const { spawned, run } = floorWorld('{ "classname" "monster_flyer" "origin" "0 0 200" }');
    const m = spawned[0];
    expect(m.flags & EntityFlags.Fly).toBeTruthy();
    run(0.5);
    expect(m.origin.z).toBeGreaterThan(150);
  });
});

describe('SV_Physics_Step', () => {
  function body(entities: EntitySystem, origin: Vec3): Entity {
    const e = entities.spawn();
    e.classname = 'crate';
    e.movetype = MoveType.Step;
    e.solid = Solid.BoundingBox;
    e.mins = { x: -16, y: -16, z: -24 };
    e.maxs = { x: 16, y: 16, z: 32 };
    e.origin = origin;
    entities.linkentity(e);
    return e;
  }

  it('an entity in the air falls under gravity and lands on the floor', () => {
    const { entities, run } = floorWorld('');
    const e = body(entities, { x: 0, y: 0, z: 200 });
    run(0.1);
    expect(e.origin.z).toBeLessThan(200);
    expect(e.velocity.z).toBeLessThan(0);
    run(2);
    expect(e.origin.z).toBeCloseTo(24, 3);
    expect(e.groundentity).toBe(entities.world);
    expect(e.velocity.z).toBe(0);
  });

  it('friction stops a sliding entity on the ground', () => {
    const { entities, run } = floorWorld('');
    const e = body(entities, { x: 0, y: 0, z: 24 });
    M_CheckGround(e, MASK_MONSTERSOLID, entities);
    e.velocity = { x: 300, y: 0, z: 0 };
    run(0.1);
    expect(e.velocity.x).toBeGreaterThan(0);
    expect(e.velocity.x).toBeLessThan(300);
    run(2);
    expect(e.velocity.x).toBe(0);
    expect(e.origin.z).toBeCloseTo(24, 3);
  });

  it('a land monster under water runs out of air and drowns; it does not become a swimmer', () => {
    const { entities } = floorWorld('');
    const e = body(entities, { x: 0, y: 0, z: 24 });
    e.svflags |= ServerFlags.Monster;
    e.health = 100;
    e.takedamage = true;
    entities.beginFrame(1);
    e.waterlevel = 3;
    e.watertype = 32; // CONTENTS_WATER
    e.air_finished = 0.5;
    M_WorldEffects(e, entities);
    expect(e.flags & EntityFlags.Swim).toBe(0);
    expect(e.health).toBeLessThan(100);
  });

  it('a monster whose ground moves checks it again and falls if it is gone', () => {
    const { entities, run } = floorWorld('');
    const e = body(entities, { x: 0, y: 0, z: 200 });
    e.svflags |= ServerFlags.Monster;
    const lift = entities.spawn();
    lift.classname = 'func_plat';
    e.groundentity = lift;
    e.groundentity_linkcount = lift.linkcount;
    run(0.5);
    expect(e.origin.z).toBe(200); // still on the lift
    lift.linkcount++; // the lift moved away
    run(2);
    expect(e.origin.z).toBeCloseTo(24, 3);
    expect(e.groundentity).toBe(entities.world);
  });

  it('runs the think after moving', () => {
    const { entities } = floorWorld('');
    const e = body(entities, { x: 0, y: 0, z: 24 });
    const think = vi.fn();
    e.think = think;
    e.nextthink = 0.01;
    entities.beginFrame(FRAME);
    physicsStep(e, entities, 800);
    expect(think).toHaveBeenCalledTimes(1);
  });
});

describe('monster_start v3.21', () => {
  function v321World(
    traceImpl?: (start: Vec3, mins: Vec3 | null, maxs: Vec3 | null, end: Vec3, ignore: Entity | null, mask: number) => any,
  ) {
    const trace = vi.fn(traceImpl ?? ((start: Vec3, _mins: Vec3 | null, _maxs: Vec3 | null, end: Vec3) => ({
      allsolid: false,
      startsolid: false,
      fraction: 1,
      endpos: { ...end },
      plane: null,
      surfaceFlags: 0,
      contents: 0,
      ent: null,
    })));
    const engine = { sound: vi.fn(), centerprintf: vi.fn(), modelIndex: () => 1 } as any;
    const entities = new EntitySystem(
      engine,
      { trace, pointcontents: () => 0 } as any,
      { x: 0, y: 0, z: -800 },
      1024,
      undefined,
      false,
      1,
      undefined,
      false,
      false,
      'v321',
    );
    return { entities, trace };
  }

  function makeMonster(entities: EntitySystem, origin: Vec3): Entity {
    const m = entities.spawn();
    m.classname = 'monster_test';
    m.health = 100;
    m.mins = { x: -16, y: -16, z: -24 };
    m.maxs = { x: 16, y: 16, z: 32 };
    m.origin = { ...origin };
    m.solid = Solid.BoundingBox;
    m.movetype = MoveType.Step;
    m.monsterinfo.stand = vi.fn();
    m.monsterinfo.walk = vi.fn();
    return m;
  }

  it('M_droptofloor unconditionally offsets origin.z + 1 and traces down 256 with MASK_MONSTERSOLID_321', () => {
    const floorZ = -27;
    const { entities, trace } = v321World((start, _mins, _maxs, end) => {
      if (end.z > floorZ) {
        return {
          allsolid: false,
          startsolid: false,
          fraction: 1,
          endpos: { ...end },
          plane: null,
          surfaceFlags: 0,
          contents: 0,
          ent: null,
        };
      }
      const fraction = start.z === floorZ ? 0 : (start.z - floorZ) / (start.z - end.z);
      return {
        allsolid: false,
        startsolid: false,
        fraction,
        endpos: { x: start.x, y: start.y, z: floorZ },
        plane: { normal: { x: 0, y: 0, z: 1 }, dist: 0, type: 2, signbits: 0 },
        surfaceFlags: 0,
        contents: 1,
        ent: entities.world,
      };
    });
    const m = makeMonster(entities, { x: 10, y: 20, z: 100 });
    expect(M_droptofloor(m, entities)).toBe(true);
    // First trace must already start at z + 1 (no startsolid pre-check).
    expect(trace.mock.calls[0][0]).toEqual({ x: 10, y: 20, z: 101 });
    expect(trace.mock.calls[0][3]).toEqual({ x: 10, y: 20, z: -155 });
    expect(trace.mock.calls[0][5]).toBe(MASK_MONSTERSOLID_321);
    expect(m.origin).toEqual({ x: 10, y: 20, z: -27 });

    // When the trace misses (fraction === 1), g_monster.c still leaves origin.z incremented by 1.
    const miss = v321World();
    const floating = makeMonster(miss.entities, { x: 0, y: 0, z: 50 });
    expect(M_droptofloor(floating, miss.entities)).toBe(false);
    expect(floating.origin.z).toBe(51);
  });

  it('walkmonster_start_go skips G_FixStuckObject and the brute-force adjust loop in v3.21', () => {
    const { entities, trace } = v321World((start) => ({
      allsolid: true,
      startsolid: true,
      fraction: 0,
      endpos: { ...start },
      plane: null,
      surfaceFlags: 0,
      contents: 1,
      ent: entities.world,
    }));
    const m = makeMonster(entities, { x: 10, y: 20, z: 30 });
    entities.beginFrame(0.1);
    walkmonster_start(m, entities);
    m.think!(m, entities);

    // Only the single M_droptofloor trace ran — no G_FixStuckObject sweeps or adjust offsets.
    expect(trace).toHaveBeenCalledTimes(1);
    expect(trace.mock.calls[0][0]).toEqual({ x: 10, y: 20, z: 31 });
    expect(m.origin).toEqual({ x: 10, y: 20, z: 31 });
    expect(m.yaw_speed).toBe(20);
    expect(m.viewheight).toBe(25);
    expect(m.monsterinfo.stand).toHaveBeenCalledTimes(1);
  });

  it('flymonster_start_go calls M_walkmove(0, 0) which invokes touchTriggers in v3.21', () => {
    const { entities, trace } = v321World();
    const touchTriggers = vi.spyOn(entities, 'touchTriggers');
    const m = makeMonster(entities, { x: 0, y: 0, z: 200 });
    entities.beginFrame(0.1);
    flymonster_start(m, entities);
    m.think!(m, entities);

    expect(m.flags & EntityFlags.Fly).toBeTruthy();
    expect(m.yaw_speed).toBe(10);
    expect(m.viewheight).toBe(25);
    expect(trace).toHaveBeenCalledTimes(1);
    expect(trace.mock.calls[0][0]).toEqual({ x: 0, y: 0, z: 200 });
    expect(trace.mock.calls[0][3]).toEqual({ x: 0, y: 0, z: 200 });
    expect(touchTriggers).toHaveBeenCalledWith(m);
  });

  it('walkmonster_start_go skips M_droptofloor at level.time >= 1 in v3.21', () => {
    const { entities, trace } = v321World();
    const m = makeMonster(entities, { x: 0, y: 0, z: 50 });
    entities.beginFrame(1.0);
    walkmonster_start(m, entities);
    m.think!(m, entities);

    expect(trace).not.toHaveBeenCalled();
    expect(m.origin.z).toBe(50);
    expect(m.yaw_speed).toBe(20);
    expect(m.viewheight).toBe(25);
  });

  it('swimmonster_start_go skips drop and walkmove and sets v3.21 yaw_speed/viewheight', () => {
    const { entities, trace } = v321World();
    const m = makeMonster(entities, { x: 0, y: 0, z: 50 });
    entities.beginFrame(0.1);
    swimmonster_start(m, entities);
    m.think!(m, entities);

    expect(m.flags & EntityFlags.Swim).toBeTruthy();
    expect(m.yaw_speed).toBe(10);
    expect(m.viewheight).toBe(10);
    expect(trace).not.toHaveBeenCalled();
    expect(m.monsterinfo.stand).toHaveBeenCalledTimes(1);
  });
});

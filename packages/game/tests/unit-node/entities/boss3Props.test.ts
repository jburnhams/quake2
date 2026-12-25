import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ATTN_NORM, RenderFx, ServerCommand, SoundChannel, TempEntity } from '@quake2ts/shared';
import { createTestContext, createTestGame, createEntityFactory } from '@quake2ts/test-utils';
import { EntityFlags, MoveType, ServerFlags, Solid } from '../../../src/entities/entity.js';
import { SpawnRegistry } from '../../../src/entities/spawn.js';
import { MulticastType } from '../../../src/imports.js';
import {
  SP_monster_boss3_stand,
  SP_monster_commander_body,
  Think_Boss3Stand,
  Use_Boss3,
  commander_body_drop,
  commander_body_think,
  commander_body_use,
  registerBoss3PropSpawns,
} from '../../../src/entities/monsters/boss3Stand.js';

describe('boss3 prop entities', () => {
  let context: ReturnType<typeof createTestContext>;
  let registry: SpawnRegistry;

  beforeEach(() => {
    vi.clearAllMocks();
    context = createTestContext();
    registry = new SpawnRegistry();
    registerBoss3PropSpawns(registry);
  });

  it('registers monster_boss3_stand and monster_commander_body', () => {
    expect(registry.get('monster_boss3_stand')).toBe(SP_monster_boss3_stand);
    expect(registry.get('monster_commander_body')).toBe(SP_monster_commander_body);
  });

  it('SP_monster_boss3_stand frees itself in deathmatch', () => {
    (context.entities as { deathmatch: boolean }).deathmatch = true;
    const boss = createEntityFactory({ number: 1, classname: 'monster_boss3_stand' });

    SP_monster_boss3_stand(boss, { ...context, keyValues: {} });

    expect(context.entities.free).toHaveBeenCalledWith(boss);
  });

  it('SP_monster_boss3_stand initializes model, bounds, frame, sound, use, and think', () => {
    const sys = context.entities;
    const boss = createEntityFactory({ number: 2, classname: 'monster_boss3_stand' });

    SP_monster_boss3_stand(boss, { ...context, keyValues: {} });

    expect(boss.movetype).toBe(MoveType.Step);
    expect(boss.solid).toBe(Solid.BoundingBox);
    expect(boss.model).toBe('models/monsters/boss3/rider/tris.md2');
    expect(boss.frame).toBe(414);
    expect(boss.mins).toEqual({ x: -32, y: -32, z: 0 });
    expect(boss.maxs).toEqual({ x: 32, y: 32, z: 90 });
    expect(sys.soundIndex).toHaveBeenCalledWith('misc/bigtele.wav');
    expect(boss.use).toBeDefined();
    expect(boss.think).toBeDefined();
    expect(boss.nextthink).toBeCloseTo(sys.timeSeconds + 0.025, 5);
    expect(sys.linkentity).toHaveBeenCalledWith(boss);
  });

  it('SP_monster_boss3_stand uses 0.1s initial think in v321 ruleset', () => {
    const sys = context.entities;
    sys.ruleset = 'v321';
    const boss = createEntityFactory({ number: 2, classname: 'monster_boss3_stand' });

    SP_monster_boss3_stand(boss, { ...context, keyValues: {} });

    expect(boss.nextthink).toBeCloseTo(sys.timeSeconds + 0.1, 5);
  });

  it('Think_Boss3Stand cycles from FRAME_stand201 (414) through FRAME_stand260 (473)', () => {
    const sys = context.entities;
    const boss = createEntityFactory({ number: 3, classname: 'monster_boss3_stand', frame: 414 });

    Think_Boss3Stand(boss, sys);
    expect(boss.frame).toBe(415);
    expect(boss.nextthink).toBeCloseTo(sys.timeSeconds + 0.1, 5);

    boss.frame = 473;
    Think_Boss3Stand(boss, sys);
    expect(boss.frame).toBe(414);
    expect(boss.nextthink).toBeCloseTo(sys.timeSeconds + 0.1, 5);
  });

  it('Use_Boss3 multicasts TE_BOSSTPORT and hides entity in rerelease', () => {
    const sys = context.entities;
    const boss = createEntityFactory({
      number: 4,
      classname: 'monster_boss3_stand',
      origin: { x: 10, y: 20, z: 30 },
      solid: Solid.BoundingBox,
    });

    Use_Boss3(boss, null, null, sys);

    expect(sys.multicast).toHaveBeenCalledWith(
      { x: 10, y: 20, z: 30 },
      MulticastType.Pvs,
      ServerCommand.temp_entity,
      TempEntity.BOSSTPORT,
      { x: 10, y: 20, z: 30 },
    );
    expect(boss.svflags & ServerFlags.NoClient).toBeTruthy();
    expect(boss.solid).toBe(Solid.Not);
    expect(sys.free).not.toHaveBeenCalled();
  });

  it('Use_Boss3 multicasts TE_BOSSTPORT and frees entity in v321 ruleset', () => {
    const sys = context.entities;
    sys.ruleset = 'v321';
    const boss = createEntityFactory({
      number: 4,
      classname: 'monster_boss3_stand',
      origin: { x: 10, y: 20, z: 30 },
    });

    Use_Boss3(boss, null, null, sys);

    expect(sys.multicast).toHaveBeenCalledWith(
      { x: 10, y: 20, z: 30 },
      MulticastType.Pvs,
      ServerCommand.temp_entity,
      TempEntity.BOSSTPORT,
      { x: 10, y: 20, z: 30 },
    );
    expect(sys.free).toHaveBeenCalledWith(boss);
  });

  it('snapshot excludes monster_boss3_stand after Use_Boss3 sets NoClient in rerelease', () => {
    const { game } = createTestGame({ config: { ruleset: 'rerelease' } });
    const boss = game.entities.spawn();
    boss.classname = 'monster_boss3_stand';
    SP_monster_boss3_stand(boss, { entities: game.entities, keyValues: {} } as any);

    const before = game.frame({ frame: 1, deltaMs: 25, nowMs: 25 });
    expect(before.state.packetEntities.some((e) => e.number === boss.index)).toBe(true);

    Use_Boss3(boss, null, null, game.entities);
    expect(boss.svflags & ServerFlags.NoClient).toBeTruthy();

    const after = game.frame({ frame: 2, deltaMs: 25, nowMs: 50 });
    expect(after.state.packetEntities.some((e) => e.number === boss.index)).toBe(false);
  });

  it('SP_monster_commander_body initializes model, flags, sounds, and drop think', () => {
    const sys = context.entities;
    const body = createEntityFactory({
      number: 5,
      classname: 'monster_commander_body',
      origin: { x: 50, y: 60, z: 70 },
    });

    SP_monster_commander_body(body, { ...context, keyValues: {} });

    expect(body.movetype).toBe(MoveType.None);
    expect(body.solid).toBe(Solid.BoundingBox);
    expect(body.model).toBe('models/monsters/commandr/tris.md2');
    expect(body.mins).toEqual({ x: -32, y: -32, z: 0 });
    expect(body.maxs).toEqual({ x: 32, y: 32, z: 48 });
    expect(body.takedamage).toBe(true);
    expect(body.flags).toBe(EntityFlags.GodMode);
    expect(body.renderfx & RenderFx.FrameLerp).toBe(0);
    expect(sys.soundIndex).toHaveBeenCalledWith('tank/thud.wav');
    expect(sys.soundIndex).toHaveBeenCalledWith('tank/pain.wav');
    expect(body.nextthink).toBeCloseTo(sys.timeSeconds + 0.02, 5);
    expect(sys.linkentity).toHaveBeenCalledWith(body);
  });

  it('SP_monster_commander_body sets FrameLerp and 0.5s drop think in v321 ruleset', () => {
    const sys = context.entities;
    sys.ruleset = 'v321';
    const body = createEntityFactory({
      number: 5,
      classname: 'monster_commander_body',
      origin: { x: 50, y: 60, z: 70 },
    });

    SP_monster_commander_body(body, { ...context, keyValues: {} });

    expect(body.renderfx & RenderFx.FrameLerp).toBeTruthy();
    expect(body.nextthink).toBeCloseTo(sys.timeSeconds + 0.5, 5);
  });

  it('commander_body_drop switches to MOVETYPE_TOSS and raises origin.z by 2', () => {
    const body = createEntityFactory({
      number: 6,
      classname: 'monster_commander_body',
      origin: { x: 10, y: 20, z: 30 },
    });

    commander_body_drop(body);

    expect(body.movetype).toBe(MoveType.Toss);
    expect(body.origin).toEqual({ x: 10, y: 20, z: 32 });
  });

  it('commander_body_use plays tank/pain.wav and schedules commander_body_think', () => {
    const sys = context.entities;
    const body = createEntityFactory({ number: 7, classname: 'monster_commander_body', frame: 20 });

    commander_body_use(body, null, null, sys);

    expect(sys.sound).toHaveBeenCalledWith(body, SoundChannel.Body, 'tank/pain.wav', 1, ATTN_NORM, 0);
    expect(body.nextthink).toBeCloseTo(sys.timeSeconds + 0.1, 5);
    expect(body.think).toBeDefined();

    // Advance frames 21 -> 22 (thud) -> 23 -> 24 (stop)
    commander_body_think(body, sys);
    expect(body.frame).toBe(21);
    expect(body.nextthink).toBeCloseTo(sys.timeSeconds + 0.1, 5);
    expect(sys.sound).toHaveBeenCalledTimes(1);

    commander_body_think(body, sys);
    expect(body.frame).toBe(22);
    expect(body.nextthink).toBeCloseTo(sys.timeSeconds + 0.1, 5);
    expect(sys.sound).toHaveBeenCalledWith(body, SoundChannel.Body, 'tank/thud.wav', 1, ATTN_NORM, 0);

    commander_body_think(body, sys);
    expect(body.frame).toBe(23);
    expect(body.nextthink).toBeCloseTo(sys.timeSeconds + 0.1, 5);

    commander_body_think(body, sys);
    expect(body.frame).toBe(24);
    expect(body.nextthink).toBe(0);
  });
});

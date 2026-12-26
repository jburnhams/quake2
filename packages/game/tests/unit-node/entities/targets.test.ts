import { describe, it, expect, vi } from 'vitest';
import { applyEntityKeyValues, createDefaultSpawnRegistry, spawnEntityFromDictionary } from '../../../src/entities/spawn.js';
import { EntitySystem } from '../../../src/entities/system.js';
import { Solid, ServerFlags } from '../../../src/entities/entity.js';
import { EntityEffects } from '../../../src/entities/enums.js';
import { ConfigStringIndex } from '@quake2ts/shared';

describe('Target Entities', () => {
  const registry = createDefaultSpawnRegistry();
  const mockEngine = {
        soundIndex: vi.fn().mockReturnValue(1),
        modelIndex: vi.fn().mockReturnValue(1),
        sound: vi.fn(),
  };
  const entities = new EntitySystem(mockEngine as any, undefined, undefined, 2048);
  (entities.imports as any).configstring = vi.fn();

  it('target_secret counts a secret, fires its targets and frees itself when used', () => {
    const useTargetsMock = vi.spyOn(entities, 'useTargets');
    const activator = entities.spawn();
    const before = entities.level.total_secrets ?? 0;
    const target = spawnEntityFromDictionary({ classname: 'target_secret' }, { registry, entities });
    expect(target.svflags & ServerFlags.NoClient).toBeTruthy();
    expect(entities.level.total_secrets).toBe(before + 1);

    target.use(target, null, activator, entities);
    expect(useTargetsMock).toHaveBeenCalledWith(target, activator);
    expect(entities.level.found_secrets).toBe(1);
    expect(target.inUse).toBe(false);
  });

  it('target_goal should trigger targets when used', () => {
    const useTargetsMock = vi.spyOn(entities, 'useTargets');
    const activator = entities.spawn();
    const target = spawnEntityFromDictionary({ classname: 'target_goal' }, { registry, entities });
    target.activator = activator;

    target.use(target, null, activator, entities);
    expect(useTargetsMock).toHaveBeenCalledWith(target, activator);
  });

  it('target_changelevel should be created with a map', () => {
    const target = spawnEntityFromDictionary({ classname: 'target_changelevel', map: 'new_level' }, { registry, entities });
    expect(target).not.toBeNull();
    expect(target.map).toBe('new_level');
    expect(target.svflags & ServerFlags.NoClient).toBeTruthy();
  });

  it('target_explosion should be created', () => {
    const target = spawnEntityFromDictionary({ classname: 'target_explosion' }, { registry, entities });
    expect(target).not.toBeNull();
    expect(target.svflags & ServerFlags.NoClient).toBe(ServerFlags.NoClient);
    expect(target.use).toBeDefined();
  });

  it('target_splash should be created', () => {
    const target = spawnEntityFromDictionary({ classname: 'target_splash' }, { registry, entities });
    expect(target).not.toBeNull();
    expect(target.svflags & ServerFlags.NoClient).toBe(ServerFlags.NoClient);
    expect(target.use).toBeDefined();
  });

  it('target_earthquake should trigger and update client state', () => {
    const activator = entities.spawn();
    (activator as any).client = { quake_time: 0 };

    const target = spawnEntityFromDictionary({ classname: 'target_earthquake', count: '5', speed: '200' }, { registry, entities });
    expect(target).not.toBeNull();
    expect(target.count).toBe(5);
    expect(target.speed).toBe(200);

    // Initial state
    expect((activator as any).client.quake_time).toBe(0);

    // Fire it
    target.use(target, null, activator, entities);

    // Manually call think to simulate frame
    if (target.think) {
        entities.beginFrame(1.0);
        target.think(target);

        expect((activator as any).client.quake_time).toBeCloseTo(2.0);
    }
  });

  it('target_lightramp should calculate movedir and update configstring', () => {
    const configStringMock = entities.imports.configstring;

    const target = spawnEntityFromDictionary({
        classname: 'target_lightramp',
        target: 'some_light',
        message: 'az', // 'a' to 'z'
        speed: '10' // 10 seconds
    }, { registry, entities });

    // Spawn dummy light target
    const light = entities.spawn();
    light.classname = 'light';
    light.targetname = 'some_light';
    light.style = 5;

    // Trigger
    target.use(target, null, null, entities);

    // Verify target found
    expect(target.enemy).toBe(light);

    // Call think to verify configstring update
    entities.beginFrame(5.0); // 5 seconds later

    if (target.think) {
        target.think(target);

        // 'a' is 97, 'z' is 122. Range 25.
        // Halfway (5s / 10s) = 0.5 * 25 = 12.5.
        // 97 + 12.5 = 109.5 -> 'm' (109) or 'n' (110).
        expect(configStringMock).toHaveBeenCalled();
        const callArgs = (configStringMock as any).mock.calls[0];
        expect(callArgs[0]).toBe(ConfigStringIndex.Lights + 5);
        expect(callArgs[1].length).toBe(1);
    }
  });

  it('target_killplayers damages visible non-client entities and damages each player only once', () => {
    const localEngine = {
      soundIndex: vi.fn().mockReturnValue(1),
      modelIndex: vi.fn().mockReturnValue(1),
      sound: vi.fn(),
    };
    const sys = new EntitySystem(localEngine as any, undefined, undefined, 2048);
    Object.defineProperty(sys, 'maxClients', { value: 1 });
    sys.inPVS = () => true;

    const player = sys.spawn();
    expect(player.index).toBe(1);
    player.client = { inventory: { armor: null, items: new Set() } } as any;
    player.health = 100;
    player.takedamage = true;
    const playerDie = vi.fn();
    player.die = playerDie;

    const monster = sys.spawn();
    monster.health = 50;
    monster.takedamage = true;
    const monsterDie = vi.fn();
    monster.die = monsterDie;

    const killer = spawnEntityFromDictionary({ classname: 'target_killplayers' }, { registry, entities: sys });
    expect(killer.svflags).toBe(ServerFlags.NoClient);

    killer.use?.(killer, null, null);

    expect(monster.health).toBe(0);
    expect(monsterDie).toHaveBeenCalledTimes(1);
    // T_Damage clamps health at -999; die running only once proves the PVS pass skipped the client.
    expect(player.health).toBe(-999);
    expect(playerDie).toHaveBeenCalledTimes(1);
  });

  it('target_blacklight and target_orb spawn with expected props, rotate on think, and free in deathmatch', () => {
    const localEngine = { soundIndex: vi.fn().mockReturnValue(1), modelIndex: vi.fn().mockReturnValue(7), sound: vi.fn() };
    const sys = new EntitySystem(localEngine as any, undefined, undefined, 2048);
    sys.beginFrame(0.1);

    const bl = spawnEntityFromDictionary({ classname: 'target_blacklight' }, { registry, entities: sys });
    expect(bl.modelindex).toBe(7);
    expect(bl.scale).toBe(6);
    expect(bl.skin).toBe(0);
    expect(bl.effects & (EntityEffects.TrackerTrail | EntityEffects.Tracker)).toBe(EntityEffects.TrackerTrail | EntityEffects.Tracker);
    bl.think?.(bl, sys);
    expect(bl.nextthink).toBe(Math.round((0.1 + sys.frameTimeSeconds) * 1000) / 1000);

    const orb = spawnEntityFromDictionary({ classname: 'target_orb' }, { registry, entities: sys });
    expect(orb.modelindex).toBe(7);
    expect(orb.scale).toBe(8);
    expect(orb.skin).toBe(1);
    expect(orb.frame).toBe(2);
    expect(orb.effects & EntityEffects.SphereTrans).toBe(EntityEffects.SphereTrans);
    expect(orb.nextthink).toBe(0.2);

    const dmSys = new EntitySystem(localEngine as any, undefined, undefined, 2048);
    Object.defineProperty(dmSys, 'deathmatch', { value: true });
    const dmBl = spawnEntityFromDictionary({ classname: 'target_blacklight' }, { registry, entities: dmSys });
    const dmOrb = spawnEntityFromDictionary({ classname: 'target_orb' }, { registry, entities: dmSys });
    expect(dmBl).toBeNull();
    expect(dmOrb).toBeNull();
  });

  it('applyEntityKeyValues ignores non-spawn "sound" key while preserving "sounds"', () => {
    const localEngine = { soundIndex: vi.fn().mockReturnValue(1), modelIndex: vi.fn().mockReturnValue(1), sound: vi.fn() };
    const sys = new EntitySystem(localEngine as any, undefined, undefined, 2048);
    const ent = sys.spawn();
    ent.sound = 0;
    applyEntityKeyValues(ent, { sound: '9', sounds: '4' });
    expect(ent.sound).toBe(0);
    expect(ent.sounds).toBe(4);
  });

  it('target_blaster precaches weapons/laser2.wav and stores noise_index', () => {
    const localEngine = { soundIndex: vi.fn().mockReturnValue(42), modelIndex: vi.fn().mockReturnValue(1), sound: vi.fn() };
    const sys = new EntitySystem(localEngine as any, undefined, undefined, 2048);
    const ent = spawnEntityFromDictionary({ classname: 'target_blaster' }, { registry, entities: sys });
    expect(ent).not.toBeNull();
    expect(localEngine.soundIndex).toHaveBeenCalledWith('weapons/laser2.wav');
    expect(ent!.noise_index).toBe(42);
  });

  it('target_lightramp uses frameTimeSeconds for slope and nextthink scheduling', () => {
    const configstring = vi.fn();
    const localEngine = { soundIndex: vi.fn().mockReturnValue(1), modelIndex: vi.fn().mockReturnValue(1), sound: vi.fn() };
    const sys = new EntitySystem(localEngine as any, undefined, undefined, 2048);
    (sys.imports as any).configstring = configstring;
    Object.defineProperty(sys, 'frameTimeSeconds', { value: 0.025, configurable: true });
    sys.beginFrame(2.7);

    const light = sys.spawn();
    light.classname = 'light';
    light.targetname = 'ramp_light';
    light.style = 5;

    const ramp = spawnEntityFromDictionary({
      classname: 'target_lightramp',
      target: 'ramp_light',
      message: 'az',
      speed: '1',
    }, { registry, entities: sys });
    expect(ramp).not.toBeNull();
    expect(ramp!.movedir.z).toBeCloseTo(25 / (1 / 0.025), 6);

    ramp!.use?.(ramp!, null, null, sys);
    expect(ramp!.nextthink).toBe(2.725);
  });
});

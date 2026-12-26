import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  ATTN_NORM,
  MASK_MONSTERSOLID,
  RenderFx,
  SoundChannel,
} from '@quake2ts/shared';
import { createTestContext, createTestGame, createEntityFactory } from '@quake2ts/test-utils';
import { AIFlags } from '../../../src/ai/constants.js';
import { MASK_MONSTERSOLID_321 } from '../../../src/ai/m_move321.js';
import { monsterThinkFor } from '../../../src/ai/monster.js';
import { T_Damage } from '../../../src/combat/damage.js';
import { DamageMod } from '../../../src/combat/damageMods.js';
import { DeadFlag, Entity, EntityFlags, MoveType, ServerFlags, Solid } from '../../../src/entities/entity.js';
import { SpawnRegistry } from '../../../src/entities/spawn.js';
import {
  AnglesNormalize,
  SP_turret_base,
  SP_turret_breach,
  SP_turret_driver,
  SP_turret_invisible_brain,
  SnapToEights,
  getMoveAngles,
  registerTurretBrushSpawns,
  turret_blocked,
  turret_brain_activate,
  turret_brain_deactivate,
  turret_brain_link,
  turret_brain_think,
  turret_breach_finish_init,
  turret_breach_fire,
  turret_breach_think,
  turret_driver_die,
  turret_driver_link,
  turret_driver_think,
} from '../../../src/entities/turret.js';
import { fire_rocket } from '../../../src/entities/projectiles.js';
import { parseSaveFile } from '../../../src/save/save.js';

vi.mock('../../../src/combat/damage.js', () => ({
  T_Damage: vi.fn(),
}));

vi.mock('../../../src/entities/projectiles.js', () => ({
  fire_rocket: vi.fn(),
}));

describe('turret helpers', () => {
  it('AnglesNormalize wraps pitch and yaw into [0, 360] and leaves roll unchanged', () => {
    const angles = { x: 400, y: -45, z: 725 };
    AnglesNormalize(angles);
    expect(angles).toEqual({ x: 40, y: 315, z: 725 });

    const neg = { x: -370, y: 730, z: -12 };
    AnglesNormalize(neg);
    expect(neg).toEqual({ x: 350, y: 10, z: -12 });

    const invalid = { x: Number.POSITIVE_INFINITY, y: Number.NaN, z: 0 };
    AnglesNormalize(invalid);
    expect(invalid).toEqual({ x: 0, y: 0, z: 0 });
  });

  it('SnapToEights snaps positive and negative values using truncation toward zero', () => {
    expect(SnapToEights(0)).toBe(0);
    expect(SnapToEights(1.07)).toBe(1.125);
    expect(SnapToEights(1.06)).toBe(1.0);
    expect(SnapToEights(-1.07)).toBe(-1.125);
    expect(SnapToEights(-1.06)).toBe(-1.0);
    expect(SnapToEights(0.0625)).toBe(0.125);
    expect(SnapToEights(-0.0625)).toBe(-0.125);
  });
});

describe('turret brush entities', () => {
  let context: ReturnType<typeof createTestContext>;
  let registry: SpawnRegistry;

  beforeEach(() => {
    vi.clearAllMocks();
    context = createTestContext();
    registry = new SpawnRegistry();
    registerTurretBrushSpawns(registry);
  });

  it('registers turret_breach, turret_base, and turret_driver', () => {
    expect(registry.get('turret_breach')).toBe(SP_turret_breach);
    expect(registry.get('turret_base')).toBe(SP_turret_base);
    expect(registry.get('turret_driver')).toBe(SP_turret_driver);
    expect(registry.get('turret_invisible_brain')).toBe(SP_turret_invisible_brain);
  });

  it('SP_turret_breach applies default speed, dmg, and pitch/yaw bounds', () => {
    const breach = createEntityFactory({
      number: 1,
      classname: 'turret_breach',
      model: '*1',
      angles: { x: 0, y: 90, z: 0 },
    });

    SP_turret_breach(breach, { ...context, keyValues: {} });

    expect(breach.solid).toBe(Solid.Bsp);
    expect(breach.movetype).toBe(MoveType.Push);
    expect(breach.speed).toBe(50);
    expect(breach.dmg).toBe(10);
    expect(breach.pos1).toEqual({ x: 30, y: 0, z: 0 });
    expect(breach.pos2).toEqual({ x: -30, y: 360, z: 0 });
    expect(breach.ideal_yaw).toBe(90);
    expect(getMoveAngles(breach).y).toBe(90);
    expect(breach.blocked).toBeDefined();
    expect(breach.think).toBeDefined();
    expect(breach.nextthink).toBeCloseTo(context.entities.timeSeconds + context.entities.frameTimeSeconds, 5);
  });

  it('SP_turret_breach parses minpitch, maxpitch, minyaw, and maxyaw from keyValues', () => {
    const breach = createEntityFactory({
      number: 2,
      classname: 'turret_breach',
      model: '*2',
    });

    SP_turret_breach(breach, {
      ...context,
      keyValues: {
        minpitch: '-45',
        maxpitch: '20',
        minyaw: '45',
        maxyaw: '135',
      },
    });

    expect(breach.pos1).toEqual({ x: 45, y: 45, z: 0 });
    expect(breach.pos2).toEqual({ x: -20, y: 135, z: 0 });
  });

  it('SP_turret_breach treats explicit 0 as default for minpitch, maxpitch, and maxyaw', () => {
    const breach = createEntityFactory({
      number: 3,
      classname: 'turret_breach',
      model: '*3',
    });

    SP_turret_breach(breach, {
      ...context,
      keyValues: {
        minpitch: '0',
        maxpitch: '0',
        minyaw: '0',
        maxyaw: '0',
      },
    });

    expect(breach.pos1).toEqual({ x: 30, y: 0, z: 0 });
    expect(breach.pos2).toEqual({ x: -30, y: 360, z: 0 });
  });

  it('SP_turret_base configures BSP push brush with turret_blocked', () => {
    const base = createEntityFactory({
      number: 4,
      classname: 'turret_base',
      model: '*4',
    });

    SP_turret_base(base, { ...context, keyValues: {} });

    expect(base.solid).toBe(Solid.Bsp);
    expect(base.movetype).toBe(MoveType.Push);
    expect(base.blocked).toBeDefined();
    expect(context.entities.linkentity).toHaveBeenCalledWith(base);
  });

  it('turret_breach_finish_init resolves muzzle target, frees it, sets teammaster dmg, and thinks immediately', () => {
    const sys = context.entities;
    const base = sys.spawn();
    base.classname = 'turret_base';
    base.teammaster = base;

    const breach = sys.spawn();
    breach.classname = 'turret_breach';
    breach.origin = { x: 100, y: 200, z: 50 };
    breach.angles = { x: 0, y: 90, z: 0 };
    breach.speed = 50;
    breach.dmg = 25;
    breach.target = 'muzzle_tip';
    breach.teammaster = base;
    base.teamchain = breach;

    const muzzle = sys.spawn();
    muzzle.classname = 'info_notnull';
    muzzle.targetname = 'muzzle_tip';
    muzzle.origin = { x: 132, y: 200, z: 58 };
    sys.registerTarget?.(muzzle);

    SP_turret_breach(breach, { ...context, keyValues: {} });
    vi.mocked(sys.free).mockClear();

    turret_breach_finish_init(breach, sys);

    expect(breach.move_origin).toEqual({ x: 32, y: 0, z: 8 });
    expect(sys.free).toHaveBeenCalledWith(muzzle);
    expect(base.dmg).toBe(25);
    expect(breach.nextthink).toBeCloseTo(sys.timeSeconds + sys.frameTimeSeconds, 5);
  });

  it('turret_driver_link attaches driver to end of teamchain and turret_driver_die detaches safely', () => {
    const sys = context.entities;
    const base = sys.spawn();
    base.classname = 'turret_base';
    base.teammaster = base;

    const breach = sys.spawn();
    breach.classname = 'turret_breach';
    breach.targetname = 't_breach';
    breach.origin = { x: 100, y: 0, z: 50 };
    breach.angles = { x: 0, y: 90, z: 0 };
    breach.teammaster = base;
    base.teamchain = breach;
    sys.registerTarget?.(breach);

    const driver = sys.spawn();
    driver.classname = 'turret_driver';
    driver.target = 't_breach';
    driver.origin = { x: 100, y: -32, z: 40 };

    SP_turret_driver(driver, { ...context, keyValues: {} });
    getMoveAngles(breach).x = -15;

    turret_driver_link(driver, sys);

    expect(driver.target_ent).toBe(breach);
    expect(breach.owner).toBe(driver);
    expect(base.owner).toBe(driver);
    expect(driver.angles).toEqual({ x: 0, y: 90, z: 0 });
    expect(driver.move_origin.x).toBeCloseTo(32, 5);
    expect(driver.move_origin.y).toBeCloseTo(270, 5);
    expect(driver.move_origin.z).toBeCloseTo(-10, 5);
    expect(breach.teamchain).toBe(driver);
    expect(driver.teammaster).toBe(base);
    expect(driver.flags & EntityFlags.TeamSlave).toBeTruthy();

    driver.angles = { x: 15, y: 90, z: 0 };
    turret_driver_die(driver, null, null, 10, driver.origin, DamageMod.BLASTER, sys);

    expect(getMoveAngles(breach).x).toBe(0);
    expect(breach.teamchain).toBeNull();
    expect(driver.teammaster).toBeNull();
    expect(driver.flags & EntityFlags.TeamSlave).toBe(0);
    expect(breach.owner).toBeNull();
    expect(base.owner).toBeNull();
    expect(driver.deadflag).toBe(DeadFlag.Dead);
    expect(driver.angles.x).toBe(0);
    expect(driver.movetype).toBe(MoveType.Step);
    expect(driver.think).toBe(monsterThinkFor(sys));

    // Calling again when already detached must not throw
    expect(() => turret_driver_die(driver, null, null, 10, driver.origin, DamageMod.BLASTER, sys)).not.toThrow();
  });

  it('turret_driver_die skips rerelease movetype/think/angle transition in v321', () => {
    const sys = context.entities;
    (sys as { ruleset: string }).ruleset = 'v321';

    const base = sys.spawn();
    base.classname = 'turret_base';
    base.teammaster = base;

    const breach = sys.spawn();
    breach.classname = 'turret_breach';
    breach.targetname = 't_breach_321';
    breach.origin = { x: 100, y: 0, z: 50 };
    breach.angles = { x: 0, y: 90, z: 0 };
    breach.teammaster = base;
    base.teamchain = breach;
    sys.registerTarget?.(breach);

    const driver = sys.spawn();
    driver.classname = 'turret_driver';
    driver.target = 't_breach_321';
    driver.origin = { x: 100, y: -32, z: 40 };

    SP_turret_driver(driver, { ...context, keyValues: {} });
    turret_driver_link(driver, sys);
    driver.angles = { x: 15, y: 90, z: 0 };
    const originalThink = driver.think;

    turret_driver_die(driver, null, null, 10, driver.origin, DamageMod.BLASTER, sys);

    expect(breach.teamchain).toBeNull();
    expect(driver.teammaster).toBeNull();
    expect(driver.flags & EntityFlags.TeamSlave).toBe(0);
    expect(breach.owner).toBeNull();
    expect(base.owner).toBeNull();
    expect(driver.deadflag).toBe(DeadFlag.Dead);
    expect(driver.movetype).toBe(MoveType.Push);
    expect(driver.think).toBe(originalThink);
    expect(driver.think).not.toBe(monsterThinkFor(sys));
    expect(driver.angles.x).toBe(15);
  });

  it('turret_breach_think clamps angles, syncs teamchain avelocity.y, drives owner velocity, and fires rocket', () => {
    const sys = context.entities;
    const base = createEntityFactory({ number: 10, classname: 'turret_base' });
    const breach = createEntityFactory({
      number: 11,
      classname: 'turret_breach',
      origin: { x: 0, y: 0, z: 0 },
      angles: { x: 0, y: 0, z: 0 },
      move_origin: { x: 32, y: 0, z: 0 },
      pos1: { x: 30, y: 0, z: 0 },
      pos2: { x: -30, y: 90, z: 0 },
      speed: 50,
      spawnflags: 65536,
      teammaster: base,
    });
    base.teammaster = base;
    base.teamchain = breach;

    const driver = createEntityFactory({
      number: 12,
      classname: 'turret_driver',
      origin: { x: 32, y: 0, z: 0 },
      move_origin: { x: 32, y: 0, z: 0 },
    });
    breach.owner = driver;
    base.owner = driver;

    (sys as { ruleset: string }).ruleset = 'v321';
    getMoveAngles(breach).x = 200; // wraps to -160, clamps to -30
    getMoveAngles(breach).y = 100; // clamps to 90

    turret_breach_think(breach, sys);

    expect(getMoveAngles(breach).x).toBe(-30);
    expect(getMoveAngles(breach).y).toBe(90);
    expect(breach.avelocity.x).toBeCloseTo(-50, 5);
    expect(breach.avelocity.y).toBeCloseTo(50, 5);
    expect(base.avelocity.y).toBeCloseTo(50, 5);
    expect(driver.avelocity.x).toBeCloseTo(-50, 5);
    expect(driver.avelocity.y).toBeCloseTo(50, 5);
    expect(breach.spawnflags & 65536).toBe(0);
    expect(fire_rocket).toHaveBeenCalledTimes(1);
    expect(sys.positionedSound).toHaveBeenCalledWith(
      { x: 32, y: 0, z: 0 },
      breach,
      SoundChannel.Weapon,
      'weapons/rocklf1a.wav',
      1,
      ATTN_NORM,
      0,
    );
  });

  it('SP_turret_driver frees in deathmatch and configures v321 mask & total_monsters in SP', () => {
    const dmContext = createTestContext();
    (dmContext.entities as { deathmatch: boolean }).deathmatch = true;
    const dmDriver = createEntityFactory({ number: 20, classname: 'turret_driver' });
    SP_turret_driver(dmDriver, { ...dmContext, keyValues: {} });
    expect(dmContext.entities.free).toHaveBeenCalledWith(dmDriver);

    (context.entities as { ruleset: string }).ruleset = 'v321';
    (context.entities as unknown as { getModItem: (name: string) => undefined }).getModItem = vi.fn();
    const beforeTotal = (context.entities.level as { total_monsters?: number }).total_monsters ?? 0;
    const spDriver = createEntityFactory({
      number: 21,
      classname: 'turret_driver',
      item: 'ammo_rockets',
    });

    SP_turret_driver(spDriver, { ...context, keyValues: {} });

    expect(spDriver.movetype).toBe(MoveType.Push);
    expect(spDriver.solid).toBe(Solid.BoundingBox);
    expect(spDriver.health).toBe(100);
    expect(spDriver.gib_health).toBe(0);
    expect(spDriver.mass).toBe(200);
    expect(spDriver.viewheight).toBe(24);
    expect(spDriver.clipmask).toBe(MASK_MONSTERSOLID_321);
    expect(spDriver.svflags & ServerFlags.Monster).toBeTruthy();
    expect(spDriver.renderfx & RenderFx.FrameLerp).toBeTruthy();
    expect(spDriver.flags & EntityFlags.NoKnockback).toBeTruthy();
    expect(spDriver.monsterinfo.aiflags & (AIFlags.StandGround | AIFlags.Ducked)).toBe(
      AIFlags.StandGround | AIFlags.Ducked,
    );
    expect(spDriver.monsterinfo.stand).toBeDefined();
    expect(spDriver.gitem).toBeDefined();
    expect((context.entities.level as { total_monsters?: number }).total_monsters).toBe(beforeTotal + 1);

    const rereleaseContext = createTestContext();
    const rrDriver = createEntityFactory({ number: 22, classname: 'turret_driver' });
    SP_turret_driver(rrDriver, { ...rereleaseContext, keyValues: {} });
    expect(rrDriver.clipmask).toBe(MASK_MONSTERSOLID);
  });

  it('turret_driver_think aims at visible enemy and queues fire after reaction time', () => {
    const sys = context.entities;
    (sys as { ruleset: string; skill: number; timeSeconds: number }).ruleset = 'v321';
    (sys as { ruleset: string; skill: number; timeSeconds: number }).skill = 2; // reaction_time = 1.0
    (sys as { ruleset: string; skill: number; timeSeconds: number }).timeSeconds = 5.0;

    const breach = createEntityFactory({
      number: 30,
      classname: 'turret_breach',
      origin: { x: 0, y: 0, z: 0 },
    });
    const enemy = createEntityFactory({
      number: 31,
      classname: 'player',
      origin: { x: 100, y: 100, z: 0 },
      viewheight: 0,
      health: 100,
    });
    enemy.inUse = true;
    const driver = createEntityFactory({
      number: 32,
      classname: 'turret_driver',
      origin: { x: 0, y: 0, z: 0 },
      enemy,
      target_ent: breach,
    });
    driver.monsterinfo.trail_time = 3.5;

    turret_driver_think(driver, sys);

    expect(getMoveAngles(breach).x).toBeCloseTo(0, 5);
    expect(getMoveAngles(breach).y).toBe(45);
    expect(getMoveAngles(breach).z).toBe(0);
    expect(breach.spawnflags & 65536).toBe(65536);
    expect(driver.monsterinfo.attack_finished).toBeCloseTo(7.0, 5);

    // Non-45-degree target verifies v321 truncates to whole degrees (vectoangles321)
    enemy.origin = { x: 100, y: 50, z: 25 };
    driver.monsterinfo.attack_finished = 99;
    turret_driver_think(driver, sys);
    expect(Number.isInteger(getMoveAngles(breach).x)).toBe(true);
    expect(Number.isInteger(getMoveAngles(breach).y)).toBe(true);
    expect(getMoveAngles(breach).y).toBe(26);
  });

  it('turret_blocked applies MOD_CRUSH using teammaster owner and dmg', () => {
    const sys = context.entities;
    const owner = createEntityFactory({ number: 40, classname: 'turret_driver' });
    const master = createEntityFactory({ number: 41, classname: 'turret_base', dmg: 15, owner });
    const breach = createEntityFactory({ number: 42, classname: 'turret_breach', teammaster: master });
    const target = createEntityFactory({ number: 43, classname: 'player', takedamage: true });

    turret_blocked(breach, target, sys);

    expect(T_Damage).toHaveBeenCalledWith(
      target,
      breach,
      owner,
      { x: 0, y: 0, z: 0 },
      target.origin,
      { x: 0, y: 0, z: 0 },
      15,
      10,
      0,
      DamageMod.CRUSH,
      sys.timeSeconds,
      expect.any(Function),
      undefined,
      sys,
    );
  });

  it('preserves non-info_notnull targets during turret_breach_finish_init', () => {
    const sys = context.entities;
    const breach = sys.spawn();
    breach.classname = 'turret_breach';
    breach.origin = { x: 0, y: 0, z: 0 };
    breach.angles = { x: 0, y: 0, z: 0 };
    breach.speed = 50;
    breach.dmg = 10;
    breach.target = 'shared_target';

    const other = sys.spawn();
    other.classname = 'func_wall';
    other.targetname = 'shared_target';
    other.origin = { x: 16, y: 0, z: 0 };
    sys.registerTarget?.(other);

    SP_turret_breach(breach, { ...context, keyValues: {} });
    vi.mocked(sys.free).mockClear();

    turret_breach_finish_init(breach, sys);

    expect(breach.move_origin).toEqual({ x: 16, y: 0, z: 0 });
    expect(sys.free).not.toHaveBeenCalledWith(other);
  });

  it('does not let a second driver overwrite owner or truncate siblings on death', () => {
    const sys = context.entities;
    const base = sys.spawn();
    base.classname = 'turret_base';
    base.teammaster = base;

    const breach = sys.spawn();
    breach.classname = 'turret_breach';
    breach.targetname = 't_shared';
    breach.origin = { x: 0, y: 0, z: 0 };
    breach.angles = { x: 0, y: 0, z: 0 };
    breach.teammaster = base;
    base.teamchain = breach;
    sys.registerTarget?.(breach);

    const driver1 = sys.spawn();
    driver1.classname = 'turret_driver';
    driver1.target = 't_shared';
    driver1.inUse = true;
    driver1.health = 100;

    const driver2 = sys.spawn();
    driver2.classname = 'turret_driver';
    driver2.target = 't_shared';
    driver2.inUse = true;
    driver2.health = 100;

    turret_driver_link(driver1, sys);
    expect(breach.owner).toBe(driver1);

    turret_driver_link(driver2, sys);
    expect(breach.owner).toBe(driver1);
    expect(driver1.teamchain).toBeNull();

    // If driver1 dies while another entity follows it in the chain, only driver1 is removed.
    const trailing = sys.spawn();
    driver1.teamchain = trailing;
    turret_driver_die(driver1, null, null, 100, { x: 0, y: 0, z: 0 }, DamageMod.UNKNOWN, sys);
    expect(breach.owner).toBeNull();
    expect(breach.teamchain).toBe(trailing);
  });

  it('SP_turret_invisible_brain frees itself when missing killtarget or target', () => {
    const sys = context.entities;
    const warn = vi.fn();

    const noKill = sys.spawn();
    noKill.target = 'b';
    SP_turret_invisible_brain(noKill, { ...context, keyValues: {}, warn });
    expect(sys.free).toHaveBeenCalledWith(noKill);
    expect(warn).toHaveBeenCalledWith('turret_invisible_brain with no killtarget!');

    vi.mocked(sys.free).mockClear();
    warn.mockClear();

    const noTarget = sys.spawn();
    noTarget.killtarget = 'k';
    SP_turret_invisible_brain(noTarget, { ...context, keyValues: {}, warn });
    expect(sys.free).toHaveBeenCalledWith(noTarget);
    expect(warn).toHaveBeenCalledWith('turret_invisible_brain with no target!');
  });

  it('turret_invisible_brain links, propagates activator, aims at bbox center, and fires', () => {
    const sys = context.entities;
    sys.timeSeconds = 1.0;
    sys.skill = 2;

    const base = sys.spawn();
    base.classname = 'turret_base';
    base.teammaster = base;

    const breach = sys.spawn();
    breach.classname = 'turret_breach';
    breach.targetname = 't_brain_breach';
    breach.origin = { x: 0, y: 0, z: 0 };
    breach.angles = { x: 0, y: 0, z: 0 };
    breach.teammaster = base;
    base.teamchain = breach;
    sys.registerTarget?.(breach);

    const enemy = sys.spawn();
    enemy.classname = 'func_train';
    enemy.targetname = 't_barrier';
    enemy.inUse = true;
    enemy.absmin = { x: 100, y: -10, z: 10 };
    enemy.absmax = { x: 120, y: 10, z: 30 };
    sys.registerTarget?.(enemy);

    const player = sys.spawn();
    player.classname = 'player';

    const brain = sys.spawn();
    brain.classname = 'turret_invisible_brain';
    brain.targetname = 't_brain';
    brain.target = 't_brain_breach';
    brain.killtarget = 't_barrier';
    brain.origin = { x: -32, y: 0, z: 16 };
    brain.wait = 2;
    brain.delay = 0.5;

    SP_turret_invisible_brain(brain, { ...context, keyValues: {} });
    expect(brain.movetype).toBe(MoveType.Push);
    expect(brain.use).toBeDefined();
    expect(brain.think).toBeUndefined();

    // Activate switches use to deactivate and schedules link.
    turret_brain_activate(brain, player, sys);
    expect(brain.enemy).toBe(player);
    expect(brain.activator).toBe(player);
    expect(brain.monsterinfo.attack_finished).toBe(3);

    turret_brain_link(brain, sys);
    expect(brain.enemy).toBe(enemy);
    expect(brain.target_ent).toBe(breach);
    expect(breach.owner).toBe(brain);
    expect(base.owner).toBe(brain);
    expect(base.activator).toBe(player);
    expect(breach.teamchain).toBe(brain);
    expect(brain.teammaster).toBe(base);
    expect(brain.flags & EntityFlags.TeamSlave).toBeTruthy();

    vi.mocked(sys.trace).mockReturnValue({ fraction: 1, ent: null, endpos: { x: 110, y: 0, z: 20 } } as any);
    sys.timeSeconds = 3.5;
    brain.monsterinfo.trail_time = 2.0;
    turret_brain_think(brain, sys);
    expect(breach.spawnflags & 65536).toBeTruthy();
    expect(getMoveAngles(breach).y).toBeCloseTo(0, 4);
    expect(getMoveAngles(breach).x).toBeLessThan(0);

    // Deactivate clears think and nextthink.
    turret_brain_deactivate(brain);
    expect(brain.think).toBeUndefined();
    expect(brain.nextthink).toBe(0);
  });

  it('turret_brain_think stops when linked breach is freed', () => {
    const sys = context.entities;
    const breach = sys.spawn();
    breach.inUse = false;
    breach.spawnflags = 0;

    const brain = sys.spawn();
    brain.enemy = null;
    brain.target_ent = breach;
    brain.think = () => {};
    brain.nextthink = 5;

    turret_brain_think(brain, sys);
    expect(brain.target_ent).toBeNull();
    expect(brain.think).toBeUndefined();
    expect(brain.nextthink).toBe(0);
    expect(breach.spawnflags).toBe(0);
  });

  it('turret_brain_think stops before target acquisition when breach slot is reused', () => {
    const { game } = createTestGame({ config: { ruleset: 'rerelease' } });
    const sys = game.entities;
    sys.beginFrame(0.5);

    const breach = sys.spawn();
    breach.targetname = 't_reuse_breach';
    breach.teammaster = breach;

    const brain = sys.spawn();
    brain.target = 't_reuse_breach';
    brain.killtarget = 't_reuse_enemy';
    brain.think = () => {};
    brain.nextthink = 5;

    turret_brain_link(brain, sys);
    expect(brain.target_ent).toBe(breach);

    sys.free(breach);
    const replacement = sys.spawn();
    expect(replacement).toBe(breach);
    expect(replacement.inUse).toBe(true);
    expect(replacement.spawn_count).toBeGreaterThan(0);

    brain.enemy = null;
    turret_brain_think(brain, sys);
    expect(brain.target_ent).toBeNull();
    expect(brain.think).toBeUndefined();
    expect(brain.nextthink).toBe(0);
    expect(replacement.spawnflags).toBe(0);
  });

  it('turret_brain_think stops when breach slot is reused after save/load', () => {
    const { game: game1 } = createTestGame({ config: { ruleset: 'rerelease' } });
    const sys1 = game1.entities;
    sys1.beginFrame(0.5);

    const breach = sys1.spawn();
    breach.targetname = 't_save_breach';
    breach.teammaster = breach;

    const brain = sys1.spawn();
    brain.target = 't_save_breach';
    brain.killtarget = 't_save_enemy';

    turret_brain_link(brain, sys1);
    expect(brain.target_ent).toBe(breach);

    const text = JSON.stringify(game1.createSave('rhangar1', 1, 0));
    expect(sys1.unsaveable.size).toBe(0);

    const { game: game2 } = createTestGame({ config: { ruleset: 'rerelease' } });
    game2.loadSave(parseSaveFile(text));

    const loadedBrain = game2.entities.getByIndex(brain.index)!;
    const loadedBreach = game2.entities.getByIndex(breach.index)!;
    expect(loadedBrain).not.toBe(brain);
    expect(loadedBreach).not.toBe(breach);
    expect(loadedBrain.target_ent).toBe(loadedBreach);
    expect(loadedBrain.think).toBeDefined();

    game2.entities.free(loadedBreach);
    const replacement = game2.entities.spawn();
    expect(replacement).toBe(loadedBreach);
    expect(replacement.inUse).toBe(true);
    expect(replacement.spawn_count).toBeGreaterThan(0);

    loadedBrain.enemy = null;
    loadedBrain.think!(loadedBrain, game2.entities);
    expect(loadedBrain.target_ent).toBeNull();
    expect(loadedBrain.think).toBeUndefined();
    expect(loadedBrain.nextthink).toBe(0);
    expect(replacement.spawnflags).toBe(0);
  });

  it('turret_breach_fire attributes rockets to brain activator when present', () => {
    const sys = context.entities;
    const breach = sys.spawn();
    breach.angles = { x: 0, y: 0, z: 0 };
    breach.origin = { x: 0, y: 0, z: 0 };
    breach.move_origin = { x: 0, y: 0, z: 0 };
    breach.teammaster = breach;

    const brain = sys.spawn();
    const player = sys.spawn();
    brain.activator = player;
    breach.owner = brain;

    turret_breach_fire(breach, sys);
    expect(fire_rocket).toHaveBeenLastCalledWith(
      player,
      expect.anything(),
      expect.anything(),
      expect.any(Number),
      expect.any(Number),
      150,
      expect.any(Number),
      sys,
    );

    brain.activator = null;
    turret_breach_fire(breach, sys);
    expect(fire_rocket).toHaveBeenLastCalledWith(
      brain,
      expect.anything(),
      expect.anything(),
      expect.any(Number),
      expect.any(Number),
      150,
      expect.any(Number),
      sys,
    );

    const driver = sys.spawn();
    driver.activator = null;
    breach.owner = driver;
    turret_breach_fire(breach, sys);
    expect(fire_rocket).toHaveBeenLastCalledWith(
      driver,
      expect.anything(),
      expect.anything(),
      expect.any(Number),
      expect.any(Number),
      150,
      expect.any(Number),
      sys,
    );

    const v321Context = createTestContext();
    const v321Sys = v321Context.entities;
    (v321Sys as { ruleset: string }).ruleset = 'v321';
    const v321Breach = v321Sys.spawn();
    v321Breach.angles = { x: 0, y: 0, z: 0 };
    v321Breach.origin = { x: 0, y: 0, z: 0 };
    v321Breach.move_origin = { x: 0, y: 0, z: 0 };
    v321Breach.teammaster = v321Breach;
    const v321Driver = v321Sys.spawn();
    const v321Player = v321Sys.spawn();
    v321Driver.activator = v321Player;
    v321Breach.owner = v321Driver;
    turret_breach_fire(v321Breach, v321Sys);
    expect(fire_rocket).toHaveBeenLastCalledWith(
      v321Driver,
      expect.anything(),
      expect.anything(),
      expect.any(Number),
      expect.any(Number),
      150,
      expect.any(Number),
      v321Sys,
    );
  });

  it('turret_breach_think drops SnapToEights in rerelease and preserves it in v321', () => {
    const make = (ruleset: 'rerelease' | 'v321') => {
      const ctx = createTestContext();
      const s = ctx.entities;
      (s as { ruleset: string }).ruleset = ruleset;
      const base = createEntityFactory({ number: 50, classname: 'turret_base' });
      const breach = createEntityFactory({
        number: 51,
        classname: 'turret_breach',
        origin: { x: 0, y: 0, z: 0 },
        angles: { x: 0, y: 15, z: 0 },
        pos1: { x: 30, y: 0, z: 0 },
        pos2: { x: -30, y: 360, z: 0 },
        speed: 50,
        teammaster: base,
      });
      base.teammaster = base;
      base.teamchain = breach;
      const driver = createEntityFactory({
        number: 52,
        classname: 'turret_driver',
        origin: { x: 0, y: 0, z: 0 },
        move_origin: { x: 32, y: 0, z: 0 },
      });
      breach.owner = driver;
      getMoveAngles(breach).x = 0;
      getMoveAngles(breach).y = 15;
      turret_breach_think(breach, s);
      return { driver, dt: ruleset === 'v321' ? 0.1 : s.frameTimeSeconds || 0.1 };
    };

    const rr = make('rerelease');
    const v321 = make('v321');
    const exactX = Math.fround(Math.fround(Math.cos(Math.fround(Math.fround(15) * Math.fround((Math.PI * 2) / 360)))) * 32);
    expect(rr.driver.velocity.x).toBe(Math.fround(exactX / Math.fround(rr.dt)));
    expect(v321.driver.velocity.x).toBe(SnapToEights(Math.cos((15 * Math.PI * 2) / 360) * 32) / v321.dt);
    expect(rr.driver.velocity.x).not.toBe(v321.driver.velocity.x);
  });
});

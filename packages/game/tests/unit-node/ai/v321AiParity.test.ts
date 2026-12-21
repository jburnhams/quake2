import { describe, expect, it, vi } from 'vitest';
import { AI_GetSightClient, ai_charge, ai_run, ai_stand, FindTarget, FoundTarget, M_CheckAttack } from '../../../src/ai/g_ai.js';
import { AIFlags, AttackState } from '../../../src/ai/constants.js';
import { anglemod321, M_MoveToGoal, SV_movestep, SV_StepDirection } from '../../../src/ai/m_move.js';
import { PlayerNoise, PNOISE_IMPACT, PNOISE_SELF } from '../../../src/ai/noise.js';
import { point_combat_touch } from '../../../src/entities/paths.js';
import { M_MoveFrame } from '../../../src/ai/monster.js';
import { createBlasterBolt } from '../../../src/entities/projectiles.js';
import { T_Damage } from '../../../src/combat/damage.js';
import { DamageFlags } from '../../../src/combat/damageFlags.js';
import { DamageMod } from '../../../src/combat/damageMods.js';
import { GIB_NONE, M_ProjectFlashSource, M_ShouldReactToPain, ThrowGib } from '../../../src/entities/monsters/support.js';
import { monster_flash_offset } from '../../../src/entities/monsters/flash.js';
import { EntityFlags, type Entity } from '../../../src/entities/entity.js';
import { M_ReactToDamage } from '../../../src/ai/monsterPain.js';
import { PlayerTrail_Add, PlayerTrail_Init321, PlayerTrail_Pick } from '../../../src/player/trail.js';
import { Glibc321Random } from '../../../src/random321.js';
import { SP_monster_flipper } from '../../../src/entities/monsters/flipper.js';
import { soldier_move_run, soldier_move_start_run, soldier_run, soldierMachinegunHolds, soldierMachinegunPauseTime } from '../../../src/entities/monsters/soldier.js';
import { floorWorld } from './floorWorld.js';

const soldier = (x: number, angle = 0) =>
  `{ "classname" "monster_soldier" "origin" "${x} 0 40" "angle" "${angle}" }`;

describe('v3.21 RNG & AI parity', () => {
  it('Glibc321Random routes all range/time/uint32 methods through rand() and consumes a draw for span === 1', () => {
    const a = new Glibc321Random();
    const b = new Glibc321Random();

    // span === 1 must still consume one rand() step (matching C's `rand() % 1`).
    expect(a.irandomRange(5, 6)).toBe(5);
    b.rand();
    expect(a.rand()).toBe(b.rand());

    // Derived range helpers stay in lockstep with a reference Glibc321Random.
    const ref = new Glibc321Random();
    const cur = new Glibc321Random();
    expect(cur.frandomRange(10, 20)).toBe(Math.fround(Math.fround(ref.frandom() * 10) + 10));
    expect(cur.frandomMax(100)).toBe(Math.fround(ref.frandom() * 100));
    expect(cur.crandomOpen()).toBe(ref.crandom());
    expect(cur.irandomUint32()).toBe(ref.rand());
    expect(cur.randomTimeRange(500, 1000)).toBe(500 + Math.trunc(ref.frandom() * 500));
  });

  it('EntitySystem sets v3.21 0.3 forward vision cone and AI_GetSightClient honours melee/show_hostile without extra RNG draws', () => {
    const { entities, spawned, run, player } = floorWorld(soldier(0, 0), { ruleset: 'v321' });
    expect(entities.aiSenses.frontDot).toBe(0.3);
    expect(entities.aiSenses.ambushFrontDot).toBe(0.3);

    const m = spawned[0]!;
    run(0.1);

    // Players with light_level <= 5 are invisible to sight under v3.21 (g_ai.c:499).
    const p = player({ x: 100, y: 0, z: 0 });
    p.light_level = 5;
    expect(AI_GetSightClient(m, entities)).toBeNull();
    p.light_level = 64;
    expect(AI_GetSightClient(m, entities)).toBe(p);

    // Shoulder position (dot = 0.0) at 200u is rejected under v3.21 (would be seen under rerelease -0.3 cone).
    p.origin = { x: 0, y: 200, z: 24 };
    entities.linkentity(p);
    expect(AI_GetSightClient(m, entities)).toBeNull();

    // Behind monster at melee range (< 80u) alerts under v3.21 and consumes 0 RNG draws for 1 player.
    p.origin = { x: -60, y: 0, z: 24 };
    entities.linkentity(p);
    const randSpy = vi.spyOn(entities.rng as Glibc321Random, 'rand');
    expect(AI_GetSightClient(m, entities)).toBe(p);
    expect(randSpy).not.toHaveBeenCalled();

    // Behind monster at 300u (< 500u): invisible until show_hostile >= timeSeconds.
    p.origin = { x: -300, y: 0, z: 24 };
    p.show_hostile = 0;
    entities.linkentity(p);
    expect(AI_GetSightClient(m, entities)).toBeNull();
    p.show_hostile = entities.timeSeconds + 1;
    expect(AI_GetSightClient(m, entities)).toBe(p);
  });

  it('SV_StepDirection under v3.21 preserves the unwrapped delta = angles.y - ideal_yaw quirk', () => {
    const { entities, spawned, run } = floorWorld(soldier(0, 90), { ruleset: 'v321' });
    const m = spawned[0]!;
    run(0.1);
    m.angles = { x: 0, y: 90, z: 0 };
    m.yaw_speed = 20;
    const xBefore = m.origin.x;

    // Turning from 90 -> 180 leaves angles.y = 110, delta = 110 - 180 = -70 (not in (45, 315)), so v3.21 steps!
    expect(SV_StepDirection(m, 180, 10, true, entities)).toBe(true);
    expect(m.origin.x).toBeLessThan(xBefore);

    // Turning from 180 -> 90 leaves angles.y = 160, delta = 160 - 90 = +70 (in (45, 315)), so v3.21 reverts origin!
    m.angles = { x: 0, y: 180, z: 0 };
    const yBefore = m.origin.y;
    expect(SV_StepDirection(m, 90, 10, true, entities)).toBe(true);
    expect(m.origin.y).toBe(yBefore);
  });

  it('M_MoveToGoal under v3.21 consumes irandomUint32 and soldier_stand never picks stand2', () => {
    const { entities, spawned, run, player } = floorWorld(soldier(0, 0), { ruleset: 'v321' });
    const m = spawned[0]!;
    run(0.1);

    // soldier_stand under v3.21 only ever uses stand1 (frames 138..167) or stand3 (frames 168..206), never stand2 (527..566).
    for (let i = 0; i < 20; i++) {
      m.monsterinfo.stand?.(m, entities);
      expect(m.monsterinfo.current_move?.firstframe).not.toBe(527);
    }

    // M_MoveToGoal under v3.21 draws from irandomUint32 for the (rand() & 3) === 1 check.
    const p = player({ x: 200, y: 0, z: 0 });
    m.goalentity = p;
    m.ideal_yaw = 0;
    const uintSpy = vi.spyOn(entities.rng, 'irandomUint32');
    M_MoveToGoal(m, 8, entities);
    expect(uintSpy).toHaveBeenCalled();
  });

  it('sets viewheight = 25 in *_start_go, runs monster_start_go before TRIGGER_SPAWN, and preserves FindTarget/ai_run v3.21 parity', () => {
    const trigSoldier = `{ "classname" "monster_soldier" "origin" "0 0 40" "spawnflags" "2" }`;
    const ambushSoldier = `{ "classname" "monster_soldier" "origin" "100 0 40" "angle" "0" "spawnflags" "1" }`;
    const { entities, spawned, run, player } = floorWorld(`${soldier(200, 0)}\n${trigSoldier}\n${ambushSoldier}`, { ruleset: 'v321' });
    const normal = spawned[0]!;
    const triggered = spawned[1]!;
    const ambush = spawned[2]!;

    // On first think, walkmonster_start_go sets viewheight = 25 (3.21 g_monster.c:684),
    // and TRIGGER_SPAWN runs monster_start_go (setting pausetime = HOLD_FOREVER)
    // before monster_triggered_start sets nextthink = 0.
    run(0.1);
    expect(normal.viewheight).toBe(25);
    expect(triggered.viewheight).toBe(25);
    expect(triggered.nextthink).toBe(0);
    expect(triggered.monsterinfo.pausetime).toBeGreaterThan(1e6);

    // Darkness rejection: light_level <= 5 cannot be acquired via sight_client (g_ai.c:499).
    const p = player({ x: 300, y: 0, z: 24 });
    p.light_level = 0;
    expect(AI_GetSightClient(normal, entities)).toBeNull();
    expect(FindTarget(normal, entities)).toBe(false);

    // Strict precedence: when sound_entity (PNOISE_SELF) and a lit sight_client both exist
    // in the same frame, sound_entity takes precedence and suppresses sight_client (g_ai.c:445).
    p.light_level = 128;
    PlayerNoise(p, { x: 300, y: 0, z: 24 }, PNOISE_SELF, entities);
    expect(FindTarget(normal, entities)).toBe(true);
    expect(normal.enemy?.classname).toBe('player_noise');

    // FindTarget returns true immediately when client === self.enemy (reused player_noise)
    // without overwriting ideal_yaw (3.21 g_ai.c:482).
    normal.ideal_yaw = 123;
    PlayerNoise(p, { x: 200, y: 200, z: 24 }, PNOISE_SELF, entities);
    expect(FindTarget(normal, entities)).toBe(true);
    expect(normal.ideal_yaw).toBe(123);

    // ai_run < 64u sound-target stop (3.21 g_ai.c:934-942): sets StandGround | TempStandGround.
    normal.enemy!.origin = { x: normal.origin.x + 20, y: normal.origin.y, z: normal.origin.z };
    ai_run(normal, 8, entities);
    expect(normal.monsterinfo.aiflags & (AIFlags.StandGround | AIFlags.TempStandGround)).toBe(
      AIFlags.StandGround | AIFlags.TempStandGround,
    );

    // Ambush gating on sound2_entity (PNOISE_IMPACT): ambush monster skips sound2_entity
    // and falls through to the visible lit sight_client (g_ai.c:450).
    p.client!.sound_entity = null;
    PlayerNoise(p, { x: 300, y: 0, z: 24 }, PNOISE_IMPACT, entities);
    expect(FindTarget(ambush, entities)).toBe(true);
    expect(ambush.enemy).toBe(p);
  });

  it('uses the classic soldier blaster-2 muzzle offset under v3.21 only', () => {
    const self = { origin: { x: 100, y: 200, z: 8 }, scale: 0 } as Entity;
    const forward = { x: 1, y: 0, z: 0 };
    const right = { x: 0, y: 1, z: 0 };
    const offset = monster_flash_offset[40]!;
    expect(M_ProjectFlashSource(self, offset, forward, right, { ruleset: 'v321' }).x).toBeCloseTo(125.3199997, 5);
    expect(M_ProjectFlashSource(self, offset, forward, right, { ruleset: 'v321' }).y).toBeCloseTo(204.32, 4);
    expect(M_ProjectFlashSource(self, offset, forward, right, { ruleset: 'v321' }).z).toBeCloseTo(30.7999992, 5);
    expect(M_ProjectFlashSource(self, offset, forward, right).x).toBeCloseTo(130.1200008, 4);
    expect(M_ProjectFlashSource(self, offset, forward, right).y).toBeCloseTo(204.32, 4);
    expect(M_ProjectFlashSource(self, offset, forward, right).z).toBeCloseTo(30.8000011, 4);

    // Index 211 is flash321's trailing {0,0,0} sentinel; indices >= 212 exist only in flash.ts.
    for (const index of [211, 220]) {
      const rrOnly = monster_flash_offset[index]!;
      expect(M_ProjectFlashSource(self, rrOnly, forward, right, { ruleset: 'v321' })).toEqual(
        M_ProjectFlashSource(self, rrOnly, forward, right),
      );
    }

    const { entities, spawned, run } = floorWorld(soldier(200, 0), { ruleset: 'v321' });
    run(0.1);
    const bolt = createBlasterBolt(entities, spawned[0]!, { x: 200, y: 0, z: 32 }, { x: -3, y: 4, z: -1 }, 5, 600, DamageMod.BLASTER);
    expect(bolt.angles.y).toBe(Math.trunc(Math.atan2(4, -3) * 180 / Math.PI));
  });

  it('does not apply low-health skin immediately when classic pain is ducked', () => {
    const { entities, spawned, run, player } = floorWorld(soldier(0, 0), { ruleset: 'v321' });
    run(0.1);
    const m = spawned[0]!;
    const p = player({ x: 100, y: 0, z: 24 });
    const setskin = vi.fn();
    m.monsterinfo.setskin = setskin;
    m.monsterinfo.aiflags |= AIFlags.Ducked;
    T_Damage(m, p, p, { x: 1, y: 0, z: 0 }, m.origin, { x: -1, y: 0, z: 0 }, 8, 0, 0, DamageMod.UNKNOWN, entities.timeSeconds, undefined, { sys: entities });
    expect(setskin).not.toHaveBeenCalled();
  });

  it('updates classic soldier low-health skin inside pain when not ducked', () => {
    const { entities, spawned, run, player } = floorWorld(soldier(0, 0), { ruleset: 'v321' });
    run(0.1);
    const m = spawned[0]!;
    m.max_health = 30;
    m.health = 30;
    m.skin = 2;
    const p = player({ x: 100, y: 0, z: 24 });
    m.enemy = p;
    T_Damage(m, p, p, { x: 1, y: 0, z: 0 }, m.origin, { x: -1, y: 0, z: 0 }, 20, 0, 0, DamageMod.UNKNOWN, entities.timeSeconds, undefined, { sys: entities });
    expect(m.health).toBe(10);
    expect(m.skin).toBe(3);
  });

  it('retains rerelease same-target aggression state while classic still assists', () => {
    const { entities, spawned, run, player } = floorWorld(`${soldier(0, 0)}
${soldier(200, 0)}`, { ruleset: 'rerelease' });
    run(0.1);
    const [targ, attacker] = spawned;
    const enemy = player({ x: 300, y: 0, z: 24 });
    targ!.enemy = enemy;
    targ!.oldenemy = attacker;
    attacker!.enemy = enemy;
    const pursuit = vi.fn();
    targ!.monsterinfo.run = pursuit;
    const health = targ!.health;
    const enemyHealth = enemy.health;
    const before = entities.timeSeconds;
    M_ReactToDamage(targ!, attacker!, null, entities);
    expect(targ!.enemy).toBe(enemy);
    expect(targ!.enemy.health).toBe(enemyHealth);
    expect(targ!.oldenemy).toBe(attacker);
    expect(targ!.health).toBe(health);
    expect(pursuit).not.toHaveBeenCalled();
    expect(targ!.monsterinfo.react_to_damage_time).toBeGreaterThanOrEqual(before + 3);
    expect(targ!.monsterinfo.react_to_damage_time).toBeLessThanOrEqual(before + 5);
  });

  it('preserves low-health skin on a surviving rerelease monster, including without a system resolver', () => {
    for (const withResolver of [true, false]) {
      const { entities, spawned, run, player } = floorWorld(soldier(0, 0), { ruleset: 'rerelease' });
      run(0.1);
      const m = spawned[0]!;
      const p = player({ x: 100, y: 0, z: 24 });
      m.enemy = p;
      const skin = vi.fn();
      m.monsterinfo.setskin = skin;
      const health = m.health;
      T_Damage(m, p, p, { x: 1, y: 0, z: 0 }, m.origin, { x: -1, y: 0, z: 0 }, 8, 0, 0, DamageMod.UNKNOWN, entities.timeSeconds, undefined, withResolver ? { sys: entities } : undefined);
      expect(m.health).toBe(health - 8);
      expect(skin).toHaveBeenCalledTimes(1);
      expect(skin).toHaveBeenCalledWith(m);
    }
  });

  it('does not require a Node process global during soldier stand selection', () => {
    for (const ruleset of ['v321', 'rerelease'] as const) {
      const { entities, spawned, run } = floorWorld(soldier(0, 0), { ruleset });
      run(0.1);
      const actor = spawned[0]!;
      const stand = actor.monsterinfo.stand;
      expect(stand).toBeTypeOf('function');
      vi.stubGlobal('process', undefined);
      try {
        // Keep the same callback and inputs the browser uses, with no Node global.
        expect(() => stand!(actor, entities)).not.toThrow();
      } finally {
        vi.unstubAllGlobals();
      }
    }
  });

  it('rescinds a completed run when classic HuntTarget fires while already running, but preserves it in rerelease', () => {
    const { entities, spawned, run } = floorWorld(soldier(0, 0), { ruleset: 'v321' });
    run(0.1);
    const m = spawned[0]!;
    m.monsterinfo.current_move = soldier_move_run;
    soldier_run(m, entities);
    expect(m.monsterinfo.current_move).toBe(soldier_move_start_run);
    entities.ruleset = 'rerelease';
    m.monsterinfo.current_move = soldier_move_run;
    soldier_run(m, entities);
    expect(m.monsterinfo.current_move).toBe(soldier_move_run);
  });

  it('preserves the v3.21 pursuit temporary goal zero absolute bounds', () => {
    const { entities, spawned, run, player } = floorWorld(soldier(0, 0), { walls: [50], ruleset: 'v321' });
    run(0.1);
    const self = spawned[0]!;
    self.origin = { x: 0, y: 0, z: 24 };
    self.groundentity = entities.world;
    entities.linkentity(self);

    const soundOwner = player({ x: 80, y: 0, z: 24 });
    PlayerNoise(soundOwner, { x: 80, y: 0, z: 24 }, PNOISE_SELF, entities);
    const sound = soundOwner.client!.sound_entity!;
    sound.flags |= EntityFlags.NoVisible;
    self.enemy = sound;
    self.goalentity = sound;
    self.monsterinfo.aiflags = AIFlags.SoundTarget | AIFlags.PursueNext | AIFlags.PursuitLastSeen | AIFlags.PursuitTemp;
    self.monsterinfo.last_sighting = { x: 8, y: 0, z: 24 };
    self.monsterinfo.saved_goal = { x: 80, y: 0, z: 24 };

    const goalSpawns: Entity[] = [];
    const goalBounds: Entity['absmin'][] = [];
    const goalOrigins: Entity['origin'][] = [];
    const spawn = entities.spawn.bind(entities);
    vi.spyOn(entities, 'spawn').mockImplementation(() => {
      const ent = spawn();
      goalSpawns.push(ent);
      for (const key of ['absmin', 'absmax'] as const) {
        let value = ent[key];
        Object.defineProperty(ent, key, {
          configurable: true,
          get: () => value,
          set: (next: Entity['absmin']) => { value = next; goalBounds.push({ ...next }); },
        });
      }
      let origin = ent.origin;
      Object.defineProperty(ent, 'origin', {
        configurable: true,
        get: () => origin,
        set: (next: Entity['origin']) => { origin = next; goalOrigins.push({ ...next }); },
      });
      return ent;
    });
    ai_run(self, 0, entities);

    // 1998 g_ai.c:986,1046: G_Spawn zeroes absmin/absmax, and the pursuit path
    // writes only s.origin. Do not turn the temporary point goal into a solid box.
    expect(goalSpawns).toHaveLength(1);
    expect(goalOrigins.length).toBeGreaterThan(0);
    expect(goalOrigins.some((p) => p.x !== 0 || p.y !== 0 || p.z !== 0)).toBe(true);
    expect(goalBounds).toEqual(expect.arrayContaining([]));
    expect(goalBounds.every((p) => p.x === 0 && p.y === 0 && p.z === 0)).toBe(true);
  });

  it('restarts hunting on friendly-fire provocation even when both monsters already share an enemy', () => {
    const { entities, spawned, run, player } = floorWorld(soldier(0, 0) + '\n' + soldier(100, 0), { ruleset: 'v321' });
    run(0.1);
    const [targ, attacker] = spawned;
    const p = player({ x: 300, y: 0, z: 24 });
    targ!.enemy = p;
    attacker!.enemy = p;
    const hunt = vi.fn();
    targ!.monsterinfo.run = hunt;
    M_ReactToDamage(targ!, attacker!, null, entities);
    expect(targ!.enemy).toBe(attacker!.enemy);
    expect(hunt).toHaveBeenCalledTimes(1);
  });

  it('rolls classic gunner fidgets with an enemy and retains the rerelease guard', () => {
    for (const classic of [true, false]) {
      const { entities, spawned, run, player } = floorWorld(
        `{ "classname" "monster_gunner" "origin" "0 0 40" "angle" "0" }`,
        { ruleset: classic ? 'v321' : 'rerelease' },
      );
      run(0.1);
      const gunner = spawned[0]!;
      gunner.enemy = player({ x: 32, y: 0, z: 24 });
      gunner.monsterinfo.aiflags = 0;
      gunner.monsterinfo.stand?.(gunner, entities);
      const before = gunner.monsterinfo.current_move;
      const fidget = vi.spyOn(entities.rng, 'frandom').mockReturnValue(0);
      gunner.monsterinfo.current_move!.frames[9]!.think!(gunner, entities);
      expect(fidget).toHaveBeenCalledTimes(classic ? 1 : 0);
      if (classic) expect(gunner.monsterinfo.current_move).not.toBe(before);
      else expect(gunner.monsterinfo.current_move).toBe(before);
    }
  });

  it('quantizes angles via anglemod321, scales M_CheckAttack by skill, and runs check_dodge321 on client blaster shots', () => {
    // 3.21 q_shared.c anglemod quantizes to 16 bits: 295 -> 294.9993896484375, +20 -> 314.9945068359375 (< 315).
    expect(anglemod321(anglemod321(295) + 20)).toBeCloseTo(314.9945068359375, 6);
    expect(anglemod321(anglemod321(295) + 20)).toBeLessThan(315);

    const { entities, spawned, run, player } = floorWorld(soldier(200, 0), { ruleset: 'v321' });
    run(0.1);
    const s = spawned[0]!;
    const p = player({ x: 350, y: 0, z: 24 });
    s.enemy = p;
    s.monsterinfo.attack = vi.fn();

    // M_CheckAttack321 returns false when attack_finished > now without drawing RNG.
    s.monsterinfo.attack_finished = entities.timeSeconds + 5;
    const randSpy = vi.spyOn(entities.rng as Glibc321Random, 'rand');
    expect(M_CheckAttack(s, entities)).toBe(false);
    expect(randSpy).not.toHaveBeenCalled();

    // When attack_finished <= now and enemy is in RANGE_NEAR, M_CheckAttack321 draws frandom()
    // and on attack sets AttackState.Missile + attack_finished = now + 2 * random().
    s.monsterinfo.attack_finished = 0;
    entities.skill = 2; // 2x chance -> 0.2
    const origFrandom = entities.rng.frandom.bind(entities.rng);
    let calls = 0;
    vi.spyOn(entities.rng, 'frandom').mockImplementation(() => (++calls === 1 ? 0.05 : 0.5));
    expect(M_CheckAttack(s, entities)).toBe(true);
    expect(s.monsterinfo.attack_state).toBe(AttackState.Missile);
    expect(s.monsterinfo.attack_finished).toBeCloseTo(entities.timeSeconds + 1.0, 5);
    vi.spyOn(entities.rng, 'frandom').mockImplementation(origFrandom);

    // check_dodge321 consumes 1 frandom() on skill === 0 when a client fires a blaster bolt.
    entities.skill = 0;
    randSpy.mockClear();
    createBlasterBolt(entities, p, { x: 350, y: 0, z: 46 }, { x: 1, y: 0, z: 0 }, 15, 1000, DamageMod.BLASTER);
    expect(randSpy).toHaveBeenCalledTimes(1);

    // On skill >= 1 (no RNG gate), firing at a facing monster invokes its dodge callback with owner + finite eta.
    entities.skill = 2;
    const dodgeSpy = vi.fn();
    s.angles = { x: 0, y: 0, z: 0 }; // facing +x toward player at x=350
    s.monsterinfo.dodge = dodgeSpy;
    createBlasterBolt(entities, p, { x: 330, y: 0, z: 32 }, { x: -1, y: 0, z: 0 }, 15, 1000, DamageMod.BLASTER);
    expect(dodgeSpy).toHaveBeenCalledTimes(1);
    expect(dodgeSpy.mock.calls[0]![0]).toBe(s);
    expect(dodgeSpy.mock.calls[0]![1]).toBe(p);
    expect(Number.isFinite(dodgeSpy.mock.calls[0]![2])).toBe(true);
    expect(dodgeSpy.mock.calls[0]![2]).toBeGreaterThan(0);
  });

  it('matches v3.21 ai_stand TempStandGround on player_noise, parasite yaw_speed/drain, and infantry pain/attack', () => {
    const parasiteSpec = `{ "classname" "monster_parasite" "origin" "0 0 40" "angle" "0" }`;
    const infantrySpec = `{ "classname" "monster_infantry" "origin" "400 0 40" "angle" "180" }`;
    const { entities, spawned, run, player } = floorWorld(`${soldier(200, 0)}\n${parasiteSpec}\n${infantrySpec}`, { ruleset: 'v321' });
    run(0.1);
    const s = spawned[0]!;
    const par = spawned[1]!;
    const inf = spawned[2]!;

    // 3.21 m_parasite.c leaves yaw_speed at walkmonster_start_go's default 20 (rerelease sets 30).
    expect(par.yaw_speed).toBe(20);

    // 3.21 g_ai.c:113-125: ai_stand clears StandGround | TempStandGround and resumes run()
    // when angles.y !== ideal_yaw even within FacingIdeal's 45-degree window (~6 deg here)
    // and even when enemy is a player_noise.
    const p = player({ x: 300, y: 10, z: 24 });
    PlayerNoise(p, { x: 300, y: 10, z: 24 }, PNOISE_SELF, entities);
    s.enemy = p.client!.sound_entity;
    s.angles = { x: 0, y: 0, z: 0 };
    s.monsterinfo.aiflags |= AIFlags.StandGround | AIFlags.TempStandGround | AIFlags.SoundTarget;
    const runSpy = vi.fn();
    s.monsterinfo.run = runSpy;
    ai_stand(s, 0, entities);
    expect(s.monsterinfo.aiflags & (AIFlags.StandGround | AIFlags.TempStandGround)).toBe(0);
    expect(runSpy).toHaveBeenCalledTimes(1);

    // 3.21 m_infantry.c: infantry_pain returns early at skill 3 without consuming RNG.
    entities.skill = 3;
    inf.pain_debounce_time = 0;
    const randSpy = vi.spyOn(entities.rng as Glibc321Random, 'rand');
    inf.pain?.(inf, p, 0, 10);
    expect(randSpy).not.toHaveBeenCalled();

    // 3.21 m_infantry.c: infantry_attack uses 80u melee threshold (attack2 when < 80u, attack1_321 otherwise).
    entities.skill = 0;
    inf.enemy = p;
    p.origin = { x: 350, y: 0, z: 40 }; // 50u from inf at (400, 0, 40) -> melee
    entities.linkentity(p);
    inf.monsterinfo.attack?.(inf, entities);
    const meleeMove = inf.monsterinfo.current_move;
    p.origin = { x: 100, y: 0, z: 40 }; // 300u from inf -> ranged attack1_321
    entities.linkentity(p);
    inf.monsterinfo.attack?.(inf, entities);
    expect(inf.monsterinfo.current_move).not.toBe(meleeMove);

    // 3.21 m_parasite.c: parasite_attack uses direct hitscan drain (5 dmg on drain03, 2 dmg on drain04; skill 1 avoids easy halving).
    entities.skill = 1;
    p.origin = { x: 120, y: 0, z: 40 };
    p.health = 100;
    entities.linkentity(p);
    par.angles = { x: 0, y: 0, z: 0 };
    par.enemy = p;
    par.monsterinfo.attack?.(par, entities);
    const drainMove = par.monsterinfo.current_move!;
    par.frame = drainMove.firstframe + 2; // FRAME_drain03 -> 5 dmg
    drainMove.frames[2]?.think?.(par, entities);
    expect(p.health).toBe(95);
    par.frame = drainMove.firstframe + 3; // FRAME_drain04 -> 2 dmg
    drainMove.frames[3]?.think?.(par, entities);
    expect(p.health).toBe(93);
  });

  it('matches v3.21 PlayerTrail_Pick, immediate T_Damage pain/die, berserk_search, and ThrowGib RNG', () => {
    const berserkSpec = `{ "classname" "monster_berserk" "origin" "100 0 40" "angle" "0" }`;
    const { entities, spawned, run, player } = floorWorld(`${soldier(200, 0)}\n${berserkSpec}`, { ruleset: 'v321' });
    PlayerTrail_Init321(entities);
    run(0.1);
    const s = spawned[0]!;
    const b = spawned[1]!;
    const p = player({ x: 300, y: 0, z: 24 });

    // PlayerTrail_Pick321 advances past nodes with timestamp <= trail_time and returns the
    // exact first newer marker (PickFirst) and subsequent marker (PickNext).
    // Place player below the floor slab so PlayerTrail_Add321's !visible(player, last) triggers.
    const t1 = entities.timeSeconds;
    p.origin = { x: 260, y: 40, z: -500 };
    p.old_origin = { x: 260, y: 40, z: 24 };
    PlayerTrail_Add(p, entities);
    run(0.2);
    const t2 = entities.timeSeconds;
    p.origin = { x: 280, y: 60, z: -500 };
    p.old_origin = { x: 280, y: 60, z: 24 };
    PlayerTrail_Add(p, entities);
    p.origin = { x: 300, y: 0, z: 24 };

    s.enemy = p;
    s.monsterinfo.trail_time = 0;
    const first = PlayerTrail_Pick(s, false, entities);
    expect(first).not.toBeNull();
    expect(first!.origin).toEqual({ x: 260, y: 40, z: 24 });
    expect(first!.timestamp).toBe(t1);

    s.monsterinfo.trail_time = t1;
    const next = PlayerTrail_Pick(s, true, entities);
    expect(next).not.toBeNull();
    expect(next!.origin).toEqual({ x: 280, y: 60, z: 24 });
    expect(next!.timestamp).toBe(t2);

    // berserk_search consumes 0 RNG under v3.21 (m_berserk.c:44).
    const randSpy = vi.spyOn(entities.rng as Glibc321Random, 'rand');
    b.monsterinfo.search?.(b, entities);
    expect(randSpy).not.toHaveBeenCalled();

    // T_Damage under v3.21 calls pain/die immediately (no M_ProcessPain deferral) and M_ReactToDamage consumes 0 RNG.
    const painSpy = vi.fn();
    const dieSpy = vi.fn();
    b.pain = painSpy;
    b.die = dieSpy;
    b.health = 50;
    randSpy.mockClear();
    T_Damage(
      b as any,
      p as any,
      p as any,
      { x: -1, y: 0, z: 0 },
      b.origin,
      { x: 1, y: 0, z: 0 },
      10,
      0,
      DamageFlags.NONE,
      DamageMod.BLASTER,
      entities.timeSeconds,
      undefined,
      { sys: entities },
      entities,
    );
    expect(painSpy).toHaveBeenCalledTimes(1);
    expect(randSpy).not.toHaveBeenCalled();

    T_Damage(
      b as any,
      p as any,
      p as any,
      { x: -1, y: 0, z: 0 },
      b.origin,
      { x: 1, y: 0, z: 0 },
      100,
      0,
      DamageFlags.NONE,
      DamageMod.BLASTER,
      entities.timeSeconds,
      undefined,
      { sys: entities },
      entities,
    );
    expect(dieSpy).toHaveBeenCalledTimes(1);

    // ThrowGib under v3.21 consumes 10 RNG draws (3 origin + 3 VelocityForDamage + 3 avelocity + 1 nextthink), not 13.
    randSpy.mockClear();
    ThrowGib(s, 'models/objects/gibs/sm_meat/tris.md2', 50, GIB_NONE, 1, entities);
    expect(randSpy).toHaveBeenCalledTimes(10);
  });

  it('matches v3.21 FoundTarget/combat-point, M_ShouldReactToPain, ai_charge single turn, flyer/berserk/gunner spawns', () => {
    const { entities, spawned, player, run } = floorWorld(
      `
      { "classname" "monster_soldier" "origin" "100 0 40" "angle" "0" "combattarget" "pc1" }
      { "classname" "point_combat" "origin" "150 0 40" "targetname" "pc1" "spawnflags" "1" }
      { "classname" "monster_berserk" "origin" "260 0 40" "angle" "180" }
      { "classname" "monster_flyer" "origin" "340 0 120" "angle" "0" }
      { "classname" "monster_gunner" "origin" "420 0 40" "angle" "180" }
    `,
      { ruleset: 'v321', skill: 0 },
    );
    run(0.2);

    const p = player({ x: 0, y: 0, z: 40 });
    const s = spawned[0]!;
    const pc = spawned[1]!;
    const b = spawned[2]!;
    const fl = spawned[3]!;
    const g = spawned[4]!;

    // Gunner uses 1998 maxs.z = 32 (rerelease raised it to 36).
    expect(g.maxs.z).toBe(32);

    // Berserk has melee only (no rerelease leap attack/dodge/duck/blocked).
    expect(b.monsterinfo.attack).toBeUndefined();
    expect(b.monsterinfo.dodge).toBeUndefined();

    // Flyer has no rerelease AlternateFly and defaults to 1998 flymonster_start_go yaw_speed = 10.
    expect(fl.monsterinfo.aiflags & AIFlags.AlternateFly).toBe(0);
    expect(fl.yaw_speed).toBe(10);

    // SV_movestep321 moves FL_FLY monsters vertically toward goalentity without snapping to the floor.
    fl.enemy = p;
    fl.goalentity = p;
    const zBefore = fl.origin.z;
    expect(SV_movestep(fl, { x: 0, y: 0, z: 0 }, false, entities)).toBe(true);
    expect(fl.origin.z).toBe(zBefore - 8);

    // M_ShouldReactToPain under v3.21 does not suppress pain for AI_COMBAT_POINT (only skill >= 3).
    s.monsterinfo.aiflags |= AIFlags.CombatPoint;
    expect(M_ShouldReactToPain(s, DamageMod.MACHINEGUN, entities)).toBe(true);
    s.monsterinfo.aiflags &= ~AIFlags.CombatPoint;

    // FoundTarget under v3.21 sets self.show_hostile + self.light_level = 128 (not enemy.show_hostile),
    // clears movetarget.targetname, and on a second FoundTarget falls through to HuntTarget() even with AI_COMBAT_POINT.
    p.show_hostile = 0;
    s.combattarget = 'pc1';
    pc.targetname = 'pc1';
    s.enemy = p;
    FoundTarget(s, entities);
    expect(s.show_hostile).toBeGreaterThan(entities.timeSeconds);
    expect(s.light_level).toBe(128);
    expect(p.show_hostile).toBe(0);
    expect(s.monsterinfo.aiflags & AIFlags.CombatPoint).not.toBe(0);
    expect(pc.targetname).toBeUndefined();
    expect(s.goalentity).toBe(pc);
    // Second FoundTarget (e.g. M_ReactToDamage) falls through to HuntTarget() under v3.21.
    FoundTarget(s, entities);
    expect(s.goalentity).toBe(p);

    // point_combat_touch under v3.21 clears other.movetarget even on HOLD and does not set AI_THIRD_EYE.
    s.movetarget = pc;
    point_combat_touch(pc, s, entities);
    expect(s.movetarget).toBeNull();
    expect(s.monsterinfo.aiflags & AIFlags.StandGround).not.toBe(0);
    expect(s.monsterinfo.aiflags & AIFlags.ThirdEye).toBe(0);

    // ai_charge under v3.21 calls M_ChangeYaw once (no rerelease double-turn when enemy is close).
    b.origin = { x: 0, y: -40, z: 40 };
    b.angles = { x: 0, y: 0, z: 0 };
    b.yaw_speed = 20;
    b.enemy = p;
    ai_charge(b, 0, entities);
    // floorWorld ticks at 40 Hz (tickScale = 4), so one M_ChangeYaw turns +5 deg (not +10 deg).
    expect(Math.round(b.angles.y)).toBe(5);
  });

  it('uses the classic flipper hull and no rerelease AlternateFly flag', () => {
    const entities = floorWorld('', { ruleset: 'v321' }).entities;
    const self = entities.spawn();
    SP_monster_flipper(self, { entities, health_multiplier: 1 });
    expect(entities.ruleset).toBe('v321');
    expect(self.mins).toEqual({ x: -16, y: -16, z: 0 });
    expect(self.maxs).toEqual({ x: 16, y: 16, z: 32 });
    expect(self.monsterinfo.aiflags & AIFlags.AlternateFly).toBe(0);
  });

  it('preserves the float32 deadline for classic SS machinegun pauses', () => {
    const pause = soldierMachinegunPauseTime(14.2, 4);
    // Measured in original C: level.time=14.1999998, pause=14.899999618530273.
    // Decimal rounding releases AI_HOLD_FRAME at 14.9, one frame too early.
    expect(pause).toBe(14.899999618530273);
    expect(Math.round(soldierMachinegunPauseTime(14.2, 4) * 1000) / 1000).toBe(14.9);
    expect(pause).toBeLessThan(14.9);
    expect(Math.fround(15.0) >= pause).toBe(true);

    const bunkerPause = soldierMachinegunPauseTime(2.2, 7);
    expect(bunkerPause).toBe(3.200000047683716);
    expect(soldierMachinegunHolds(3.1, bunkerPause)).toBe(true);
    // Original C fires at 3.20000005 and clears AI_HOLD_FRAME at its equality edge.
    expect(3.2 < bunkerPause).toBe(true);
    expect(soldierMachinegunHolds(3.2, bunkerPause)).toBe(false);

    // FRAMETIME is double 0.1 in C; round only after summing level.time + duration.
    const exactEdge = soldierMachinegunPauseTime(0.4, 0);
    expect(exactEdge).toBe(0.699999988079071);
    expect(soldierMachinegunHolds(0.7, exactEdge)).toBe(false);
  });
});

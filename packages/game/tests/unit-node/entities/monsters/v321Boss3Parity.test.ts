import { describe, expect, it, vi } from 'vitest';
import {
  ATTN_NONE,
  ATTN_NORM,
  CONTENTS_LAVA,
  CONTENTS_MONSTER,
  CONTENTS_PLAYER,
  CONTENTS_SLIME,
  CONTENTS_SOLID,
  CONTENTS_WINDOW,
  EntityEffects,
  MASK_SHOT,
  ServerCommand,
  SoundChannel,
  TempEntity,
  ZERO_VEC3,
} from '@quake2ts/shared';
import { createTestContext } from '@quake2ts/test-utils';
import { AIFlags, AttackState } from '../../../../src/ai/constants.js';
import * as aiModule from '../../../../src/ai/index.js';
import { M_CheckAttack } from '../../../../src/ai/g_ai.js';
import * as attack from '../../../../src/entities/monsters/attack.js';
import * as support from '../../../../src/entities/monsters/support.js';
import * as bfgModule from '../../../../src/entities/bfg.js';
import * as leadModule from '../../../../src/combat/lead.js';
import { MZ2 as MZ2_321, monster_flash_offset as monster_flash_offset321 } from '../../../../src/entities/monsters/flash321.js';
import { SP_monster_jorg } from '../../../../src/entities/monsters/jorg.js';
import { SP_monster_makron } from '../../../../src/entities/monsters/makron.js';
import { DeadFlag, Entity, MoveType, ServerFlags, Solid, EntityFlags } from '../../../../src/entities/entity.js';
import { fAngleVectors, fnormalized, fsub, vectoangles321 } from '../../../../src/fvec.js';

function createRulesetContext(ruleset: 'v321' | 'rerelease') {
  const context = createTestContext({ seed: 321 });
  Object.defineProperty(context.entities, 'ruleset', { value: ruleset });
  return context;
}

describe('v3.21 Boss3 (Jorg & Makron), support helpers, and attack.ts trace order', () => {
  describe('attack.ts monster_fire_railgun', () => {
    it('passes (start, ZERO_VEC3, ZERO_VEC3, end, self, MASK_SHOT) to trace', () => {
      const ctx = createRulesetContext('v321');
      const shooter = ctx.entities.spawn();
      const traceSpy = vi.spyOn(ctx.entities, 'trace').mockReturnValue({
        fraction: 1,
        endpos: { x: 8192, y: 0, z: 0 },
        ent: null,
      } as any);

      attack.monster_fire_railgun(shooter, { x: 10, y: 20, z: 30 }, { x: 1, y: 0, z: 0 }, 50, 100, 0, ctx.entities);

      expect(traceSpy).toHaveBeenCalledWith(
        { x: 10, y: 20, z: 30 },
        ZERO_VEC3,
        ZERO_VEC3,
        { x: 8202, y: 20, z: 30 },
        shooter,
        MASK_SHOT,
      );
    });
  });

  describe('support.ts v3.21 helpers', () => {
    it('monster_fire_bfg calls fire_bfg and emits muzzleflash2', () => {
      const ctx = createRulesetContext('v321');
      const self = ctx.entities.spawn();
      const fireBfgSpy = vi.spyOn(bfgModule, 'fire_bfg').mockReturnValue(ctx.entities.spawn());
      const multicastSpy = vi.spyOn(ctx.entities, 'multicast');
      const start = { x: 1, y: 2, z: 3 };
      const dir = { x: 1, y: 0, z: 0 };

      support.monster_fire_bfg(self, start, dir, 50, 300, 100, 200, MZ2_321.JORG_BFG_1, ctx.entities);

      expect(fireBfgSpy).toHaveBeenCalledWith(self, start, dir, 50, 300, 200, ctx.entities);
      expect(multicastSpy).toHaveBeenCalledWith(start, expect.anything(), ServerCommand.muzzleflash2, self.index, MZ2_321.JORG_BFG_1);
    });

    it('monster_fire_railgun calls fire_rail and emits muzzleflash2', () => {
      const ctx = createRulesetContext('v321');
      const self = ctx.entities.spawn();
      const fireRailSpy = vi.spyOn(leadModule, 'fire_rail').mockImplementation(() => {});
      const multicastSpy = vi.spyOn(ctx.entities, 'multicast');
      const start = { x: 4, y: 5, z: 6 };
      const dir = { x: 0, y: 1, z: 0 };

      support.monster_fire_railgun(self, start, dir, 50, 100, MZ2_321.MAKRON_RAILGUN_1, ctx.entities);

      expect(fireRailSpy).toHaveBeenCalledWith(self, start, dir, 50, 100, ctx.entities);
      expect(multicastSpy).toHaveBeenCalledWith(start, expect.anything(), ServerCommand.muzzleflash2, self.index, MZ2_321.MAKRON_RAILGUN_1);

      // Without mocking fire_rail, v3.21 fire_rail321 emits TempEntity.RAILTRAIL with resolved endpoint.
      fireRailSpy.mockRestore();
      multicastSpy.mockClear();
      vi.spyOn(ctx.entities, 'trace').mockReturnValue({
        ent: ctx.entities.world,
        endpos: { x: 4, y: 120, z: 6 },
        contents: 0,
        fraction: 0.5,
      } as any);
      support.monster_fire_railgun(self, start, dir, 50, 100, MZ2_321.MAKRON_RAILGUN_1, ctx.entities);
      expect(multicastSpy).toHaveBeenCalledWith(
        self.origin,
        expect.anything(),
        ServerCommand.temp_entity,
        TempEntity.RAILTRAIL,
        start,
        { x: 4, y: 120, z: 6 },
      );
      expect(multicastSpy).toHaveBeenCalledWith(start, expect.anything(), ServerCommand.muzzleflash2, self.index, MZ2_321.MAKRON_RAILGUN_1);
    });

    it('BossExplode321 emits 8 explosions then gibs and turns entity into gear head', () => {
      const ctx = createRulesetContext('v321');
      const sys = ctx.entities;
      const boss = sys.spawn();
      boss.origin = { x: 100, y: 200, z: 50 };
      boss.count = 0;
      boss.sound = 7;
      boss.solid = Solid.BoundingBox;
      boss.modelindex2 = 42;
      sys.timeSeconds = 1.0;

      const spawnSpy = vi.spyOn(sys, 'spawn');
      spawnSpy.mockClear();
      const multicastSpy = vi.spyOn(sys, 'multicast');
      vi.spyOn(sys.rng, 'irandomUint32').mockReturnValue(5);

      const expectedOffsets: Array<[number, number]> = [
        [-24, -24], [24, 24], [24, -24], [-24, 24],
        [-48, -48], [48, 48], [-48, 48], [48, -48],
      ];
      for (let i = 0; i < 8; i++) {
        support.BossExplode321(boss, sys);
        expect(boss.nextthink).toBe(1.1);
        expect(multicastSpy).toHaveBeenLastCalledWith(
          boss.origin,
          expect.anything(),
          ServerCommand.temp_entity,
          TempEntity.EXPLOSION1,
          { x: 100 + expectedOffsets[i]![0], y: 200 + expectedOffsets[i]![1], z: 50 + 24 + 5 },
        );
      }

      boss.nextthink = 0;
      support.BossExplode321(boss, sys);
      const spawned = spawnSpy.mock.results.map((r) => r.value as Entity);
      expect(boss.sound).toBe(0);
      expect(boss.deadflag).toBe(DeadFlag.Dead);
      expect(boss.solid).toBe(Solid.Not);
      expect(boss.model).toBe('models/objects/gibs/gear/tris.md2');
      expect(boss.modelindex2).toBe(0);
      expect(boss.nextthink).toBeGreaterThan(10); // ThrowHead321 schedules removal
      expect(spawned.filter((e) => e.model === 'models/objects/gibs/sm_meat/tris.md2')).toHaveLength(4);
      expect(spawned.filter((e) => e.model === 'models/objects/gibs/sm_metal/tris.md2')).toHaveLength(8);
      expect(spawned.filter((e) => e.model === 'models/objects/gibs/chest/tris.md2')).toHaveLength(1);
    });
  });

  describe('jorg (m_boss31.c) v3.21 parity', () => {
    it('spawns with v3.21 properties, sounds, modelindex2, and search behavior', () => {
      const ctx = createRulesetContext('v321');
      const sys = ctx.entities;
      const soundIndexSpy = vi.spyOn(sys, 'soundIndex');
      const soundSpy = vi.spyOn(sys, 'sound');
      const jorg = sys.spawn();

      SP_monster_jorg(jorg, ctx);

      expect(jorg.model).toBe('models/monsters/boss3/rider/tris.md2');
      expect(jorg.mins).toEqual({ x: -80, y: -80, z: 0 });
      expect(jorg.maxs).toEqual({ x: 80, y: 80, z: 140 });
      expect(jorg.health).toBe(3000);
      expect(jorg.gib_health).toBe(-2000);
      expect(jorg.mass).toBe(1000);
      expect(jorg.viewheight).toBe(25);
      expect(jorg.monsterinfo.scale).toBe(1.0);
      expect(jorg.monsterinfo.sight).toBeUndefined();
      expect(jorg.monsterinfo.checkattack).not.toBe(M_CheckAttack);
      expect(soundIndexSpy).toHaveBeenCalledWith('boss3/bs3srch1.wav');
      expect(soundIndexSpy).toHaveBeenCalledWith('boss3/d_hit.wav');
      expect(soundIndexSpy).toHaveBeenCalledWith('makron/brain1.wav');

      const frandomSpy = vi.spyOn(sys.rng, 'frandom');
      frandomSpy.mockReturnValueOnce(0.3);
      jorg.monsterinfo.search!(jorg);
      expect(soundSpy).toHaveBeenLastCalledWith(jorg, SoundChannel.Voice, 'boss3/bs3srch1.wav', 1, ATTN_NORM, 0);

      frandomSpy.mockReturnValueOnce(0.6);
      jorg.monsterinfo.search!(jorg);
      expect(soundSpy).toHaveBeenLastCalledWith(jorg, SoundChannel.Voice, 'boss3/bs3srch2.wav', 1, ATTN_NORM, 0);

      frandomSpy.mockReturnValueOnce(0.61);
      jorg.monsterinfo.search!(jorg);
      expect(soundSpy).toHaveBeenLastCalledWith(jorg, SoundChannel.Voice, 'boss3/bs3srch3.wav', 1, ATTN_NORM, 0);
    });

    it('plays idle and step sounds on stand and run frames', () => {
      const ctx = createRulesetContext('v321');
      const sys = ctx.entities;
      const soundSpy = vi.spyOn(sys, 'sound');
      const jorg = sys.spawn();
      SP_monster_jorg(jorg, ctx);

      const standMove = jorg.monsterinfo.current_move!;
      standMove.frames[0]!.think!(jorg, sys);
      expect(soundSpy).toHaveBeenLastCalledWith(jorg, SoundChannel.Voice, 'boss3/bs3idle1.wav', 1, ATTN_NORM, 0);
      standMove.frames[34]!.think!(jorg, sys);
      expect(soundSpy).toHaveBeenLastCalledWith(jorg, SoundChannel.Body, 'boss3/step1.wav', 1, ATTN_NORM, 0);
      standMove.frames[38]!.think!(jorg, sys);
      expect(soundSpy).toHaveBeenLastCalledWith(jorg, SoundChannel.Body, 'boss3/step2.wav', 1, ATTN_NORM, 0);
      standMove.frames[47]!.think!(jorg, sys);
      expect(soundSpy).toHaveBeenLastCalledWith(jorg, SoundChannel.Body, 'boss3/step1.wav', 1, ATTN_NORM, 0);
      standMove.frames[50]!.think!(jorg, sys);
      expect(soundSpy).toHaveBeenLastCalledWith(jorg, SoundChannel.Body, 'boss3/step2.wav', 1, ATTN_NORM, 0);

      jorg.monsterinfo.run!(jorg);
      const runMove = jorg.monsterinfo.current_move!;
      runMove.frames[0]!.think!(jorg, sys);
      expect(soundSpy).toHaveBeenLastCalledWith(jorg, SoundChannel.Body, 'boss3/step1.wav', 1, ATTN_NORM, 0);
      runMove.frames[7]!.think!(jorg, sys);
      expect(soundSpy).toHaveBeenLastCalledWith(jorg, SoundChannel.Body, 'boss3/step2.wav', 1, ATTN_NORM, 0);

      jorg.monsterinfo.aiflags |= AIFlags.StandGround;
      jorg.monsterinfo.run!(jorg);
      expect(jorg.monsterinfo.current_move!.firstframe).toBe(112);
    });

    it('uses Jorg_CheckAttack_v321 mask, ranges, chances, and no skill scaling', () => {
      const ctx = createRulesetContext('v321');
      const sys = ctx.entities;
      const jorg = sys.spawn();
      jorg.origin = { x: 0, y: 0, z: 0 };
      SP_monster_jorg(jorg, ctx);

      const enemy = sys.spawn();
      enemy.health = 100;
      enemy.viewheight = 22;
      enemy.origin = { x: 300, y: 0, z: 0 };
      jorg.enemy = enemy;

      const expectedMask = CONTENTS_SOLID | CONTENTS_MONSTER | CONTENTS_PLAYER | CONTENTS_SLIME | CONTENTS_LAVA;
      expect(expectedMask & CONTENTS_WINDOW).toBe(0);

      const traceSpy = vi.spyOn(sys, 'trace').mockReturnValue({ ent: enemy, fraction: 1 } as any);
      const frandomSpy = vi.spyOn(sys.rng, 'frandom');
      Object.defineProperty(sys, 'skill', { value: 0, configurable: true });
      sys.timeSeconds = 2;

      // NEAR = 0.4 regardless of skill
      frandomSpy.mockReturnValueOnce(0.39).mockReturnValueOnce(0.5);
      expect(jorg.monsterinfo.checkattack!(jorg, sys)).toBe(true);
      expect(jorg.monsterinfo.attack_state).toBe(AttackState.Missile);
      expect(jorg.monsterinfo.attack_finished).toBe(3);
      expect(traceSpy).toHaveBeenCalledWith(
        { x: 0, y: 0, z: 25 },
        null,
        null,
        { x: 300, y: 0, z: 22 },
        jorg,
        expectedMask,
      );

      // MID = 0.2
      jorg.monsterinfo.attack_finished = 0;
      enemy.origin = { x: 700, y: 0, z: 0 };
      frandomSpy.mockReturnValueOnce(0.2);
      expect(jorg.monsterinfo.checkattack!(jorg, sys)).toBe(false);
      frandomSpy.mockReturnValueOnce(0.19).mockReturnValueOnce(0.25);
      expect(jorg.monsterinfo.checkattack!(jorg, sys)).toBe(true);
      expect(jorg.monsterinfo.attack_finished).toBe(2.5);

      // FAR returns false
      jorg.monsterinfo.attack_finished = 0;
      enemy.origin = { x: 1000, y: 0, z: 0 };
      expect(jorg.monsterinfo.checkattack!(jorg, sys)).toBe(false);

      // StandGround = 0.4
      jorg.monsterinfo.aiflags |= AIFlags.StandGround;
      enemy.origin = { x: 700, y: 0, z: 0 };
      frandomSpy.mockReturnValueOnce(0.39).mockReturnValueOnce(0.1);
      expect(jorg.monsterinfo.checkattack!(jorg, sys)).toBe(true);

      // Melee ignores skill=0 penalty and skips trace when enemy is dead
      traceSpy.mockClear();
      enemy.health = 0;
      enemy.origin = { x: 0, y: -50, z: 0 };
      expect(jorg.monsterinfo.checkattack!(jorg, sys)).toBe(true);
      expect(traceSpy).not.toHaveBeenCalled();
      expect(jorg.ideal_yaw).toBe(-90);
      expect(jorg.monsterinfo.attack_state).toBe(AttackState.Missile);
    });

    it('runs 8-frame attack1 wind-up, reattack1 via visible(throughGlass), exact firebullet lead/flash, and BFG', () => {
      const ctx = createRulesetContext('v321');
      const sys = ctx.entities;
      const jorg = sys.spawn();
      jorg.origin = { x: 0, y: 0, z: 0 };
      jorg.angles = { x: 0, y: 0, z: 0 };
      SP_monster_jorg(jorg, ctx);

      const enemy = sys.spawn();
      enemy.origin = { x: 400, y: 50, z: 10 };
      enemy.velocity = { x: 100, y: -50, z: 20 };
      enemy.viewheight = 22;
      enemy.health = 100;
      jorg.enemy = enemy;

      const soundSpy = vi.spyOn(sys, 'sound');
      const soundIndexSpy = vi.spyOn(sys, 'soundIndex').mockReturnValue(7);
      const frandomSpy = vi.spyOn(sys.rng, 'frandom');
      frandomSpy.mockReturnValueOnce(0.75);
      jorg.monsterinfo.attack!(jorg);

      const startMove = jorg.monsterinfo.current_move!;
      expect(startMove.firstframe).toBe(0);
      expect(startMove.frames).toHaveLength(8);
      expect(soundSpy).toHaveBeenLastCalledWith(jorg, SoundChannel.Voice, 'boss3/bs3atck1.wav', 1, ATTN_NORM, 0);
      expect(soundIndexSpy).toHaveBeenCalledWith('boss3/w_loop.wav');
      expect(jorg.monsterinfo.weapon_sound).toBe(7);

      startMove.endfunc!(jorg, sys);
      const loopMove = jorg.monsterinfo.current_move!;
      expect(loopMove.firstframe).toBe(8);
      expect(loopMove.frames).toHaveLength(6);

      const bulletSpy = vi.spyOn(support, 'monster_fire_bullet').mockImplementation(() => {});
      loopMove.frames[0]!.think!(jorg, sys);

      expect(bulletSpy).toHaveBeenCalledTimes(2);
      const { forward, right } = fAngleVectors(jorg.angles);
      const startL = support.M_ProjectFlashSource(jorg, monster_flash_offset321[MZ2_321.JORG_MACHINEGUN_L1]!, forward, right, sys);
      const startR = support.M_ProjectFlashSource(jorg, monster_flash_offset321[MZ2_321.JORG_MACHINEGUN_R1]!, forward, right, sys);
      const target = {
        x: Math.fround(enemy.origin.x + Math.fround(enemy.velocity.x * -0.2)),
        y: Math.fround(enemy.origin.y + Math.fround(enemy.velocity.y * -0.2)),
        z: Math.fround(Math.fround(enemy.origin.z + Math.fround(enemy.velocity.z * -0.2)) + enemy.viewheight),
      };
      expect(bulletSpy).toHaveBeenNthCalledWith(1, jorg, startL, fnormalized(fsub(target, startL)), 6, 4, 300, 500, MZ2_321.JORG_MACHINEGUN_L1, sys);
      expect(bulletSpy).toHaveBeenNthCalledWith(2, jorg, startR, fnormalized(fsub(target, startR)), 6, 4, 300, 500, MZ2_321.JORG_MACHINEGUN_R1, sys);

      // Reattack1 keeps looping when visible and random < 0.9; clears sound and ends otherwise
      vi.spyOn(sys, 'trace').mockReturnValue({ ent: enemy, fraction: 1 } as any);
      frandomSpy.mockReturnValueOnce(0.89);
      loopMove.endfunc!(jorg, sys);
      expect(jorg.monsterinfo.current_move).toBe(loopMove);
      expect(jorg.monsterinfo.weapon_sound).not.toBe(0);

      frandomSpy.mockReturnValueOnce(0.9);
      loopMove.endfunc!(jorg, sys);
      expect(jorg.monsterinfo.current_move!.firstframe).toBe(14);
      expect(jorg.sound).toBe(0);
      expect(jorg.monsterinfo.weapon_sound).toBe(0);

      // Attack2 (BFG) uses ai_charge for 0..6 and ai_move for 7..12
      const chargeSpy = vi.spyOn(aiModule, 'ai_charge').mockImplementation(() => {});
      const moveSpy = vi.spyOn(aiModule, 'ai_move').mockImplementation(() => {});
      frandomSpy.mockReturnValueOnce(0.76);
      jorg.monsterinfo.attack!(jorg);
      const bfgMove = jorg.monsterinfo.current_move!;
      expect(bfgMove.firstframe).toBe(18);
      bfgMove.frames[6]!.ai!(jorg, 0, sys);
      bfgMove.frames[7]!.ai!(jorg, 0, sys);
      expect(chargeSpy).toHaveBeenCalledTimes(1);
      expect(moveSpy).toHaveBeenCalledTimes(1);
      chargeSpy.mockRestore();
      moveSpy.mockRestore();

      const bfgSpy = vi.spyOn(support, 'monster_fire_bfg').mockImplementation(() => {});
      bfgMove.frames[6]!.think!(jorg, sys);
      const startBfg = support.M_ProjectFlashSource(jorg, monster_flash_offset321[MZ2_321.JORG_BFG_1]!, forward, right, sys);
      const bfgTarget = { x: enemy.origin.x, y: enemy.origin.y, z: Math.fround(enemy.origin.z + enemy.viewheight) };
      expect(bfgSpy).toHaveBeenCalledWith(jorg, startBfg, fnormalized(fsub(bfgTarget, startBfg)), 50, 300, 100, 200, MZ2_321.JORG_BFG_1, sys);
      expect(soundSpy).toHaveBeenLastCalledWith(jorg, SoundChannel.Voice, 'boss3/bs3atck2.wav', 1, ATTN_NORM, 0);
    });

    it('matches jorg_pain inverted <= checks, debounce, sound clearing, skill 3, and pain3 table', () => {
      const ctx = createRulesetContext('v321');
      const sys = ctx.entities;
      const soundSpy = vi.spyOn(sys, 'sound');
      const frandomSpy = vi.spyOn(sys.rng, 'frandom');
      const jorg = sys.spawn();
      SP_monster_jorg(jorg, ctx);
      sys.timeSeconds = 1;

      // Always clears looping sound even if debounced
      jorg.sound = 99;
      jorg.monsterinfo.weapon_sound = 99;
      jorg.pain_debounce_time = 5;
      jorg.pain!(jorg, sys.world, 0, 10);
      expect(jorg.sound).toBe(0);
      expect(jorg.monsterinfo.weapon_sound).toBe(0);

      // Frame in attack1_start (0..7): <= 0.005 returns; > 0.005 flinches!
      jorg.pain_debounce_time = 0;
      jorg.frame = 3;
      frandomSpy.mockReturnValueOnce(0.005);
      jorg.pain!(jorg, sys.world, 0, 50);
      expect(jorg.pain_debounce_time).toBe(0);

      frandomSpy.mockReturnValueOnce(0.01);
      jorg.pain!(jorg, sys.world, 0, 50);
      expect(jorg.pain_debounce_time).toBe(4);
      expect(jorg.monsterinfo.current_move!.firstframe).toBe(81);

      // Frame in attack1 (8..13): <= 0.00005 returns
      jorg.pain_debounce_time = 0;
      jorg.frame = 10;
      frandomSpy.mockReturnValueOnce(0.00005);
      jorg.pain!(jorg, sys.world, 0, 80);
      expect(jorg.pain_debounce_time).toBe(0);

      frandomSpy.mockReturnValueOnce(0.0001).mockReturnValueOnce(0.2);
      jorg.pain!(jorg, sys.world, 0, 120);
      expect(jorg.monsterinfo.current_move!.firstframe).toBe(87);
      expect(soundSpy).toHaveBeenLastCalledWith(jorg, SoundChannel.Voice, 'boss3/bs3pain3.wav', 1, ATTN_NORM, 0);
      const pain3 = jorg.monsterinfo.current_move!;
      expect(pain3.frames.map((f) => f.dist)).toEqual([
        -28, -6, -3, -9, 0, 0, 0, 0, -7, 1,
        -11, -4, 0, 0, 10, 11, 0, 10, 3, 10,
        7, 17, 0, 0, 0,
      ]);
      pain3.frames[2]!.think!(jorg, sys);
      expect(soundSpy).toHaveBeenLastCalledWith(jorg, SoundChannel.Body, 'boss3/step1.wav', 1, ATTN_NORM, 0);
      pain3.frames[4]!.think!(jorg, sys);
      expect(soundSpy).toHaveBeenLastCalledWith(jorg, SoundChannel.Body, 'boss3/step2.wav', 1, ATTN_NORM, 0);
      pain3.frames[20]!.think!(jorg, sys);
      expect(soundSpy).toHaveBeenLastCalledWith(jorg, SoundChannel.Body, 'boss3/step1.wav', 1, ATTN_NORM, 0);
      pain3.frames[24]!.think!(jorg, sys);
      expect(soundSpy).toHaveBeenLastCalledWith(jorg, SoundChannel.Body, 'boss3/step2.wav', 1, ATTN_NORM, 0);

      // Nightmare (skill === 3) sets debounce but skips pain anim
      Object.defineProperty(sys, 'skill', { value: 3, configurable: true });
      jorg.pain_debounce_time = 0;
      jorg.frame = 0;
      jorg.monsterinfo.current_move = undefined;
      jorg.pain!(jorg, sys.world, 0, 60);
      expect(jorg.pain_debounce_time).toBe(4);
      expect(jorg.monsterinfo.current_move).toBeUndefined();
    });

    it('keeps SOLID_BBOX on death, tosses Makron with 0.8s timer using sight_client, and runs BossExplode321', () => {
      const ctx = createRulesetContext('v321');
      const sys = ctx.entities;
      const player = sys.spawn();
      player.inUse = true;
      player.client = {} as any;
      player.svflags |= ServerFlags.Player;
      player.health = 100;
      player.origin = { x: 400, y: 100, z: 0 };
      Object.defineProperty(sys, 'maxClients', { value: 1, configurable: true });

      const jorg = sys.spawn();
      jorg.origin = { x: 100, y: 100, z: 0 };
      jorg.target = 'exit_relay';
      SP_monster_jorg(jorg, ctx);

      sys.timeSeconds = 2.0;
      jorg.health = -3000;
      jorg.sound = 5;
      jorg.count = 9;
      jorg.die!(jorg, sys.world, sys.world, 3000, ZERO_VEC3);

      expect(jorg.solid).toBe(Solid.BoundingBox);
      expect(jorg.deadflag).toBe(DeadFlag.Dead);
      expect(jorg.takedamage).toBe(false);
      expect(jorg.sound).toBe(0);
      expect(jorg.count).toBe(0);
      const deathMove = jorg.monsterinfo.current_move!;

      // Frame 48: MakronToss_v321 schedules MakronSpawn at +0.8s
      const spawnSpy = vi.spyOn(sys, 'spawn');
      spawnSpy.mockClear();
      deathMove.frames[48]!.think!(jorg, sys);
      const spawned = spawnSpy.mock.results.map((r) => r.value as Entity);
      expect(spawned).toHaveLength(1);
      const makron = spawned[0]!;
      expect(makron.nextthink).toBe(2.8);
      expect(makron.target).toBe('exit_relay');
      expect(makron.origin).toEqual(jorg.origin);
      expect(makron.classname).toBe('noclass');

      // Run MakronSpawn
      sys.timeSeconds = 2.8;
      makron.think!(makron, sys);
      expect(makron.classname).toBe('noclass');
      expect(makron.enemy).toBeNull();
      expect(makron.velocity).toEqual({ x: 400, y: 0, z: 200 });
      expect(makron.angles.y).toBe(0);
      expect(makron.groundentity).toBeNull();

      // Frame 49: BossExplode321 sets think & nextthink; jorg_dead does not clear it
      deathMove.frames[49]!.think!(jorg, sys);
      expect(jorg.count).toBe(1);
      expect(jorg.nextthink).toBe(2.9);
      deathMove.endfunc!(jorg, sys);
      expect(jorg.nextthink).toBe(2.9);
    });
  });

  describe('makron (m_boss32.c) v3.21 parity', () => {
    it('spawns with v3.21 properties, exact frame tables, and without overwriting nextthink', () => {
      const ctx = createRulesetContext('v321');
      const sys = ctx.entities;
      sys.timeSeconds = 1.0;
      const makron = sys.spawn();
      SP_monster_makron(makron, ctx);

      expect(makron.viewheight).toBe(25);
      expect(makron.gib_health).toBe(-2000);
      expect(makron.mass).toBe(500);
      expect(makron.monsterinfo.scale).toBe(1.0);
      expect(makron.monsterinfo.current_move!.firstframe).toBe(188);
      expect(makron.monsterinfo.current_move!.lastframe).toBe(200);
      expect(makron.monsterinfo.checkattack).not.toBe(M_CheckAttack);
      expect(makron.nextthink).toBe(1 + (sys.frameTimeSeconds || 0.025));

      const soundSpy = vi.spyOn(sys, 'sound');
      makron.monsterinfo.sight!(makron, sys.world);
      expect(soundSpy).not.toHaveBeenCalled();

      makron.monsterinfo.stand!(makron);
      expect(makron.monsterinfo.current_move!.firstframe).toBe(414);
      expect(makron.monsterinfo.current_move!.lastframe).toBe(473);

      // walk reuses run_frames (ai_run) per m_boss32.c:198
      const runAiSpy = vi.spyOn(aiModule, 'ai_run').mockImplementation(() => {});
      makron.monsterinfo.walk!(makron);
      const walkMove = makron.monsterinfo.current_move!;
      expect(walkMove.firstframe).toBe(477);
      expect(walkMove.lastframe).toBe(486);
      expect(walkMove.frames.map((f) => f.dist)).toEqual([3, 12, 8, 8, 8, 6, 12, 9, 6, 12]);
      walkMove.frames[0]!.ai!(makron, 3, sys);
      expect(runAiSpy).toHaveBeenCalledWith(makron, 3, sys);
      runAiSpy.mockRestore();

      walkMove.frames[0]!.think!(makron, sys);
      expect(soundSpy).toHaveBeenLastCalledWith(makron, SoundChannel.Body, 'makron/step1.wav', 1, ATTN_NORM, 0);
      walkMove.frames[4]!.think!(makron, sys);
      expect(soundSpy).toHaveBeenLastCalledWith(makron, SoundChannel.Body, 'makron/step2.wav', 1, ATTN_NORM, 0);

      makron.monsterinfo.aiflags |= AIFlags.StandGround;
      makron.monsterinfo.run!(makron);
      expect(makron.monsterinfo.current_move!.firstframe).toBe(414);
    });

    it('matches makron_pain reversed filenames, skill 3, dangling-else, and taunt sounds', () => {
      const ctx = createRulesetContext('v321');
      const sys = ctx.entities;
      const soundSpy = vi.spyOn(sys, 'sound');
      const frandomSpy = vi.spyOn(sys.rng, 'frandom');
      const makron = sys.spawn();
      SP_monster_makron(makron, ctx);
      sys.timeSeconds = 1;

      makron.pain!(makron, sys.world, 0, 40);
      expect(soundSpy).toHaveBeenLastCalledWith(makron, SoundChannel.Voice, 'makron/pain3.wav', 1, ATTN_NONE, 0);
      expect(makron.monsterinfo.current_move!.firstframe).toBe(379);

      makron.pain_debounce_time = 0;
      makron.pain!(makron, sys.world, 0, 100);
      expect(soundSpy).toHaveBeenLastCalledWith(makron, SoundChannel.Voice, 'makron/pain2.wav', 1, ATTN_NONE, 0);
      expect(makron.monsterinfo.current_move!.firstframe).toBe(383);

      // Dangling else: damage in (110, 150] draws second roll <= 0.35 if first > 0.45
      makron.pain_debounce_time = 0;
      makron.monsterinfo.current_move = undefined;
      frandomSpy.mockReturnValueOnce(0.5).mockReturnValueOnce(0.35);
      makron.pain!(makron, sys.world, 0, 120);
      expect(soundSpy).toHaveBeenLastCalledWith(makron, SoundChannel.Voice, 'makron/pain1.wav', 1, ATTN_NONE, 0);
      const pain6 = makron.monsterinfo.current_move!;
      expect(pain6.firstframe).toBe(387);
      expect(pain6.lastframe).toBe(413);

      pain6.frames[15]!.think!(makron, sys);
      expect(soundSpy).toHaveBeenLastCalledWith(makron, SoundChannel.Body, 'makron/popup.wav', 1, ATTN_NONE, 0);
      frandomSpy.mockReturnValueOnce(0.3);
      pain6.frames[23]!.think!(makron, sys);
      expect(soundSpy).toHaveBeenLastCalledWith(makron, SoundChannel.Auto, 'makron/voice4.wav', 1, ATTN_NONE, 0);
      frandomSpy.mockReturnValueOnce(0.6);
      pain6.frames[23]!.think!(makron, sys);
      expect(soundSpy).toHaveBeenLastCalledWith(makron, SoundChannel.Auto, 'makron/voice3.wav', 1, ATTN_NONE, 0);
      frandomSpy.mockReturnValueOnce(0.61);
      pain6.frames[23]!.think!(makron, sys);
      expect(soundSpy).toHaveBeenLastCalledWith(makron, SoundChannel.Auto, 'makron/voice.wav', 1, ATTN_NONE, 0);

      // Dangling else: damage > 150 does NOTHING (0 RNG draws, no sound, no move)
      makron.pain_debounce_time = 0;
      makron.monsterinfo.current_move = undefined;
      frandomSpy.mockClear();
      soundSpy.mockClear();
      makron.pain!(makron, sys.world, 0, 151);
      expect(frandomSpy).not.toHaveBeenCalled();
      expect(soundSpy).not.toHaveBeenCalled();
      expect(makron.monsterinfo.current_move).toBeUndefined();

      // Nightmare (skill === 3) sets debounce but skips pain anim
      Object.defineProperty(sys, 'skill', { value: 3, configurable: true });
      makron.pain_debounce_time = 0;
      makron.monsterinfo.current_move = undefined;
      makron.pain!(makron, sys.world, 0, 50);
      expect(makron.pain_debounce_time).toBe(4);
      expect(makron.monsterinfo.current_move).toBeUndefined();
    });

    it('fires BFG, railgun, and hyperblaster with exact flash321 offsets and classic sweep angles', () => {
      const ctx = createRulesetContext('v321');
      const sys = ctx.entities;
      const makron = sys.spawn();
      makron.origin = { x: 0, y: 0, z: 0 };
      makron.angles = { x: 0, y: 0, z: 0 };
      SP_monster_makron(makron, ctx);

      const enemy = sys.spawn();
      enemy.origin = { x: 300, y: 0, z: 10 };
      enemy.viewheight = 22;
      makron.enemy = enemy;

      const { forward, right } = fAngleVectors(makron.angles);
      const frandomSpy = vi.spyOn(sys.rng, 'frandom');
      const soundSpy = vi.spyOn(sys, 'sound');

      // Attack3: BFG (201..208)
      const bfgSpy = vi.spyOn(support, 'monster_fire_bfg').mockImplementation(() => {});
      frandomSpy.mockReturnValueOnce(0.3);
      makron.monsterinfo.attack!(makron);
      const bfgMove = makron.monsterinfo.current_move!;
      expect(bfgMove.firstframe).toBe(201);
      expect(bfgMove.lastframe).toBe(208);
      bfgMove.frames[3]!.think!(makron, sys);
      const bfgStart = support.M_ProjectFlashSource(makron, monster_flash_offset321[MZ2_321.MAKRON_BFG]!, forward, right, sys);
      const bfgTarget = { x: enemy.origin.x, y: enemy.origin.y, z: Math.fround(enemy.origin.z + enemy.viewheight) };
      expect(soundSpy).toHaveBeenLastCalledWith(makron, SoundChannel.Voice, 'makron/bfg_fire.wav', 1, ATTN_NORM, 0);
      expect(bfgSpy).toHaveBeenCalledWith(makron, bfgStart, fnormalized(fsub(bfgTarget, bfgStart)), 50, 300, 100, 300, MZ2_321.MAKRON_BFG, sys);

      // Attack4: Hyperblaster (209..234)
      const blasterSpy = vi.spyOn(support, 'monster_fire_blaster').mockImplementation(() => {});
      soundSpy.mockClear();
      frandomSpy.mockReturnValueOnce(0.6);
      makron.monsterinfo.attack!(makron);
      const hbMove = makron.monsterinfo.current_move!;
      expect(hbMove.firstframe).toBe(209);
      expect(hbMove.lastframe).toBe(234);

      // First firing frame: FRAME_attak405 (213) => yaw + 80
      makron.frame = 213;
      hbMove.frames[4]!.think!(makron, sys);
      const hbStart1 = support.M_ProjectFlashSource(makron, monster_flash_offset321[MZ2_321.MAKRON_BLASTER_1]!, forward, right, sys);
      const hbPitch1 = vectoangles321(fsub(bfgTarget, hbStart1)).x;
      expect(blasterSpy).toHaveBeenLastCalledWith(
        makron, hbStart1, fAngleVectors({ x: hbPitch1, y: 80, z: 0 }).forward,
        15, 1000, MZ2_321.MAKRON_BLASTER_1, EntityEffects.Blaster, sys,
      );

      // Past midpoint: FRAME_attak414 (222) => offset BLASTER_10, flashtype BLASTER_1, yaw - 70
      makron.frame = 222;
      hbMove.frames[13]!.think!(makron, sys);
      const hbStart2 = support.M_ProjectFlashSource(makron, monster_flash_offset321[MZ2_321.MAKRON_BLASTER_10]!, forward, right, sys);
      const hbPitch2 = vectoangles321(fsub(bfgTarget, hbStart2)).x;
      expect(blasterSpy).toHaveBeenLastCalledWith(
        makron, hbStart2, fAngleVectors({ x: hbPitch2, y: -70, z: 0 }).forward,
        15, 1000, MZ2_321.MAKRON_BLASTER_1, EntityEffects.Blaster, sys,
      );
      expect(soundSpy).not.toHaveBeenCalled();

      // Attack5: Railgun (235..250)
      const railSpy = vi.spyOn(support, 'monster_fire_railgun').mockImplementation(() => {});
      frandomSpy.mockReturnValueOnce(0.61);
      makron.monsterinfo.attack!(makron);
      const railMove = makron.monsterinfo.current_move!;
      expect(railMove.firstframe).toBe(235);
      expect(railMove.lastframe).toBe(250);
      railMove.frames[0]!.think!(makron, sys);
      expect(soundSpy).toHaveBeenLastCalledWith(makron, SoundChannel.Weapon, 'makron/rail_up.wav', 1, ATTN_NORM, 0);
      soundSpy.mockClear();
      railMove.frames[7]!.think!(makron, sys);
      expect(makron.pos1).toEqual(bfgTarget);
      railMove.frames[8]!.think!(makron, sys);
      const railStart = support.M_ProjectFlashSource(makron, monster_flash_offset321[MZ2_321.MAKRON_RAILGUN_1]!, forward, right, sys);
      expect(railSpy).toHaveBeenCalledWith(makron, railStart, fnormalized(fsub(bfgTarget, railStart)), 50, 100, MZ2_321.MAKRON_RAILGUN_1, sys);
      expect(soundSpy).not.toHaveBeenCalled();
    });

    it('handles regular death (SOLID_BBOX, origin.y - 84 torso, death2, makron_dead) and gib death', () => {
      const ctx = createRulesetContext('v321');
      const sys = ctx.entities;
      const makron = sys.spawn();
      makron.origin = { x: 100, y: 200, z: 10 };
      makron.angles = { x: 0, y: 45, z: 0 };
      SP_monster_makron(makron, ctx);
      sys.timeSeconds = 5.0;

      const spawnSpy = vi.spyOn(sys, 'spawn');
      spawnSpy.mockClear();
      const soundSpy = vi.spyOn(sys, 'sound');
      const soundIndexSpy = vi.spyOn(sys, 'soundIndex').mockReturnValue(13);

      makron.health = 0;
      makron.die!(makron, sys.world, sys.world, 100, ZERO_VEC3);
      expect(makron.solid).toBe(Solid.BoundingBox);
      expect(makron.deadflag).toBe(DeadFlag.Dead);
      expect(makron.takedamage).toBe(true);
      expect(soundSpy).toHaveBeenLastCalledWith(makron, SoundChannel.Voice, 'makron/death.wav', 1, ATTN_NONE, 0);

      let spawned = spawnSpy.mock.results.map((r) => r.value as Entity);
      expect(spawned).toHaveLength(1);
      const torso = spawned[0]!;
      expect(torso.origin).toEqual({ x: 100, y: 116, z: 10 });
      expect(torso.movetype).toBe(MoveType.None);
      expect(torso.solid).toBe(Solid.Not);
      expect(torso.mins).toEqual({ x: -8, y: -8, z: 0 });
      expect(torso.maxs).toEqual({ x: 8, y: 8, z: 8 });
      expect(torso.frame).toBe(346);
      expect(torso.nextthink).toBe(5.2);
      expect(soundIndexSpy).toHaveBeenCalledWith('makron/spine.wav');
      expect(torso.sound).toBe(13);

      torso.frame = 364;
      torso.think!(torso, sys);
      expect(torso.frame).toBe(346);
      expect(torso.nextthink).toBe(5.1);
      expect(torso.angles).toEqual({ x: 0, y: 45, z: 0 });

      const death2 = makron.monsterinfo.current_move!;
      expect(death2.firstframe).toBe(251);
      expect(death2.lastframe).toBe(345);
      expect(death2.frames).toHaveLength(95);
      death2.frames[90]!.think!(makron, sys);
      expect(soundSpy).toHaveBeenLastCalledWith(makron, SoundChannel.Auto, 'makron/bhit.wav', 1, ATTN_NONE, 0);
      death2.frames[92]!.think!(makron, sys);
      expect(soundSpy).toHaveBeenLastCalledWith(makron, SoundChannel.Voice, 'makron/brain1.wav', 1, ATTN_NORM, 0);

      death2.endfunc!(makron, sys);
      expect(makron.mins).toEqual({ x: -60, y: -60, z: 0 });
      expect(makron.maxs).toEqual({ x: 60, y: 60, z: 72 });
      expect(makron.movetype).toBe(MoveType.Toss);
      expect(makron.svflags & ServerFlags.DeadMonster).toBe(ServerFlags.DeadMonster);
      expect(makron.nextthink).toBe(0);

      // Gib path at health <= -2000
      const makron2 = sys.spawn();
      SP_monster_makron(makron2, ctx);
      spawnSpy.mockClear();
      makron2.health = -2000;
      makron2.die!(makron2, sys.world, sys.world, 2000, ZERO_VEC3);
      spawned = spawnSpy.mock.results.map((r) => r.value as Entity);
      expect(makron2.inUse).toBe(true);
      expect(makron2.model).toBe('models/objects/gibs/gear/tris.md2');
      expect(makron2.deadflag).toBe(DeadFlag.Dead);
      expect(spawned.filter((e) => e.model === 'models/objects/gibs/sm_meat/tris.md2')).toHaveLength(1);
      expect(spawned.filter((e) => e.model === 'models/objects/gibs/sm_metal/tris.md2')).toHaveLength(4);
    });

    it('uses Makron_CheckAttack_v321 mask, ranges, chances, and no skill scaling', () => {
      const ctx = createRulesetContext('v321');
      const sys = ctx.entities;
      const makron = sys.spawn();
      makron.origin = { x: 0, y: 0, z: 0 };
      SP_monster_makron(makron, ctx);

      const enemy = sys.spawn();
      enemy.health = 100;
      enemy.viewheight = 22;
      enemy.origin = { x: 300, y: 0, z: 0 };
      makron.enemy = enemy;

      const expectedMask = CONTENTS_SOLID | CONTENTS_MONSTER | CONTENTS_PLAYER | CONTENTS_SLIME | CONTENTS_LAVA;
      const traceSpy = vi.spyOn(sys, 'trace').mockReturnValue({ ent: enemy, fraction: 1 } as any);
      const frandomSpy = vi.spyOn(sys.rng, 'frandom');
      Object.defineProperty(sys, 'skill', { value: 0, configurable: true });
      sys.timeSeconds = 3;

      frandomSpy.mockReturnValueOnce(0.39).mockReturnValueOnce(0.5);
      expect(makron.monsterinfo.checkattack!(makron, sys)).toBe(true);
      expect(makron.monsterinfo.attack_finished).toBe(4);
      expect(traceSpy).toHaveBeenCalledWith(
        { x: 0, y: 0, z: 25 },
        null,
        null,
        { x: 300, y: 0, z: 22 },
        makron,
        expectedMask,
      );

      makron.monsterinfo.attack_finished = 0;
      enemy.origin = { x: 700, y: 0, z: 0 };
      frandomSpy.mockReturnValueOnce(0.2);
      expect(makron.monsterinfo.checkattack!(makron, sys)).toBe(false);
      frandomSpy.mockReturnValueOnce(0.19).mockReturnValueOnce(0.25);
      expect(makron.monsterinfo.checkattack!(makron, sys)).toBe(true);
      expect(makron.monsterinfo.attack_finished).toBe(3.5);

      makron.monsterinfo.attack_finished = 0;
      makron.flags |= EntityFlags.Fly;
      frandomSpy.mockReturnValueOnce(0.5).mockReturnValueOnce(0.29);
      expect(makron.monsterinfo.checkattack!(makron, sys)).toBe(false);
      expect(makron.monsterinfo.attack_state).toBe(AttackState.Sliding);
    });
  });

  describe('rerelease behavior preservation', () => {
    it('keeps rerelease defaults untouched for jorg and makron', () => {
      const ctx = createRulesetContext('rerelease');
      const sys = ctx.entities;

      const jorg = sys.spawn();
      SP_monster_jorg(jorg, ctx);
      const frandomSpy = vi.spyOn(sys.rng, 'frandom').mockReturnValue(0.0);
      jorg.enemy = sys.spawn();
      jorg.monsterinfo.attack!(jorg);
      expect(jorg.monsterinfo.current_move!.firstframe).toBe(73);
      jorg.die!(jorg, sys.world, sys.world, 100, ZERO_VEC3);
      expect(jorg.solid).toBe(Solid.Not);

      const makron = sys.spawn();
      SP_monster_makron(makron, ctx);
      expect(makron.viewheight).toBe(90);
      expect(makron.monsterinfo.current_move!.firstframe).toBe(250);
      makron.die!(makron, sys.world, sys.world, 100, ZERO_VEC3);
      expect(makron.solid).toBe(Solid.Not);
      expect(makron.monsterinfo.current_move!.firstframe).toBe(155);
      frandomSpy.mockRestore();
    });
  });
});

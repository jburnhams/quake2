import { describe, it, expect, vi } from 'vitest';
import { createTestContext, createTestGame, createPlayerEntityFactory, spawnEntity } from '@quake2ts/test-utils';
import { SP_misc_insane } from '../../../../src/entities/monsters/insane.js';
import { SP_monster_gladiator } from '../../../../src/entities/monsters/gladiator.js';
import { SP_monster_hover } from '../../../../src/entities/monsters/hover.js';
import { player_die } from '../../../../src/entities/player.js';
import { EntityFlags } from '../../../../src/entities/entity.js';
import { AIFlags } from '../../../../src/ai/index.js';
import { ArmorType } from '../../../../src/combat/armor.js';
import { T_Damage } from '../../../../src/combat/damage.js';
import { DamageMod } from '../../../../src/combat/damageMods.js';
import { KeyId } from '../../../../src/inventory/playerInventory.js';

const SPAWNFLAG_INSANE_CRUCIFIED = 8;

function setRuleset(entities: object, ruleset: 'v321' | 'rerelease'): void {
  Object.defineProperty(entities, 'ruleset', { value: ruleset, configurable: true });
}

describe('v3.21 misc monster and player parity', () => {
  describe('misc_insane', () => {
    it('crucified insane skips skin RNG, sets NoKnockback and Fly, and uses classic bounds in v321', () => {
      const ctx = createTestContext();
      setRuleset(ctx.entities, 'v321');
      const irandomSpy = vi.spyOn(ctx.entities.rng, 'irandom');
      const frandomSpy = vi.spyOn(ctx.entities.rng, 'frandom');

      const ent = ctx.entities.spawn();
      ent.classname = 'misc_insane';
      ent.spawnflags = SPAWNFLAG_INSANE_CRUCIFIED;
      ent.skin = 0;

      SP_misc_insane(ent, ctx);

      expect(ent.mins).toEqual({ x: -16, y: 0, z: 0 });
      expect(ent.maxs).toEqual({ x: 16, y: 8, z: 32 });
      expect(ent.flags & EntityFlags.NoKnockback).toBeTruthy();
      expect(ent.flags & EntityFlags.Fly).toBeTruthy();
      expect(ent.mass).toBe(300);
      expect(ent.skin).toBe(0);
      expect(irandomSpy).not.toHaveBeenCalled();
      expect(frandomSpy).not.toHaveBeenCalled();
    });

    it('non-crucified insane calls walkmonster_start and draws rand()%3 for skin in v321', () => {
      const ctx = createTestContext();
      setRuleset(ctx.entities, 'v321');
      const irandomSpy = vi.spyOn(ctx.entities.rng, 'irandomUint32').mockReturnValue(2);

      const ent = ctx.entities.spawn();
      ent.classname = 'misc_insane';

      SP_misc_insane(ent, ctx);

      expect(ent.flags & EntityFlags.Fly).toBe(0);
      expect(ent.flags & EntityFlags.NoKnockback).toBe(0);
      // one rand() for monster_start's frame goes through irandomRange, one is the skin's
      expect(irandomSpy).toHaveBeenLastCalledWith();
      expect(ent.skin).toBe(2);
    });

    it('insane_moan draws 0 RNG values and insane_scream draws 1 RNG value in v321', () => {
      const ctx = createTestContext();
      setRuleset(ctx.entities, 'v321');
      const ent = ctx.entities.spawn();
      ent.classname = 'misc_insane';
      ent.spawnflags = SPAWNFLAG_INSANE_CRUCIFIED;

      SP_misc_insane(ent, ctx);

      // Stand switches crucified insane to insane_move_cross (frame 0 = insane_moan).
      ent.monsterinfo.stand!(ent, ctx.entities);
      const crossMove = ent.monsterinfo.current_move!;
      const moanThink = crossMove.frames[0].think!;

      // Even with attack_finished in the future, v321 always plays moan with 0 RNG draws.
      ent.monsterinfo.attack_finished = ctx.entities.timeSeconds + 99;

      const soundSpy = vi.spyOn(ctx.entities, 'sound');
      const irandomSpy = vi.spyOn(ctx.entities.rng, 'irandomUint32');
      const frandomSpy = vi.spyOn(ctx.entities.rng, 'frandom');

      moanThink(ent, ctx.entities);

      expect(soundSpy).toHaveBeenCalledWith(ent, 2, 'insane/insane7.wav', 1, 2, 0);
      expect(irandomSpy).not.toHaveBeenCalled();
      expect(frandomSpy).not.toHaveBeenCalled();

      // Switch to struggle_cross (frame 0 = insane_scream).
      soundSpy.mockClear();
      vi.spyOn(ctx.entities.rng, 'frandom').mockReturnValueOnce(0.95);
      crossMove.endfunc!(ent, ctx.entities);
      const struggleMove = ent.monsterinfo.current_move!;
      const screamThink = struggleMove.frames[0].think!;

      irandomSpy.mockClear();
      frandomSpy.mockClear();
      irandomSpy.mockReturnValueOnce(3);

      screamThink(ent, ctx.entities);

      expect(irandomSpy).toHaveBeenCalledTimes(1);
      expect(frandomSpy).not.toHaveBeenCalled();
      expect(soundSpy).toHaveBeenCalledWith(ent, 2, 'insane/insane4.wav', 1, 2, 0);
    });
  });

  describe('monster_gladiator', () => {
    it('enters run_move with a zero-health player_noise enemy in v321', () => {
      const ctx = createTestContext();
      setRuleset(ctx.entities, 'v321');
      const ent = ctx.entities.spawn();
      ent.classname = 'monster_gladiator';
      SP_monster_gladiator(ent, ctx);

      const noise = ctx.entities.spawn();
      noise.classname = 'player_noise';
      noise.health = 0;
      ent.enemy = noise;

      ent.monsterinfo.run!(ent, ctx.entities);
      expect(ent.monsterinfo.current_move?.firstframe).toBe(23);

      // With AI_STAND_GROUND set, v321 gladiator stays in stand_move.
      ent.monsterinfo.aiflags |= AIFlags.StandGround;
      ent.monsterinfo.run!(ent, ctx.entities);
      expect(ent.monsterinfo.current_move?.firstframe).toBe(0);
    });

    it('keeps running in the rerelease whatever the enemy health, unless standing ground', () => {
      const ctx = createTestContext();
      const ent = ctx.entities.spawn();
      ent.classname = 'monster_gladiator';
      SP_monster_gladiator(ent, ctx);

      const noise = ctx.entities.spawn();
      noise.classname = 'player_noise';
      noise.health = 0;
      ent.enemy = noise;

      ent.monsterinfo.run!(ent, ctx.entities);
      expect(ent.monsterinfo.current_move?.firstframe).toBe(23);
    });
  });

  describe('monster_hover', () => {
    it('gets yaw_speed = 10 after flymonster_start_go in v321', () => {
      const ctx = createTestContext();
      setRuleset(ctx.entities, 'v321');
      const ent = ctx.entities.spawn();
      ent.classname = 'monster_hover';

      SP_monster_hover(ent, ctx);
      expect(ent.yaw_speed).toBeFalsy();

      ent.think!(ent, ctx.entities);
      expect(ent.yaw_speed).toBe(10);
    });

    it('keeps yaw_speed = 18 in rerelease', () => {
      const ctx = createTestContext();
      const ent = ctx.entities.spawn();
      ent.classname = 'monster_hover';

      SP_monster_hover(ent, ctx);
      expect(ent.yaw_speed).toBe(18);

      ent.think!(ent, ctx.entities);
      expect(ent.yaw_speed).toBe(18);
    });
  });

  describe('player_die', () => {
    it('clears client.inventory.armor in v321 so subsequent damage is not absorbed', () => {
      const { game } = createTestGame();
      const sys = game.entities;
      setRuleset(sys, 'v321');

      const player = spawnEntity(sys, createPlayerEntityFactory({
        health: 0,
        origin: { x: 0, y: 0, z: 0 },
      }));
      player.client!.inventory.armor = { armorType: ArmorType.COMBAT, armorCount: 100 };
      player.client!.inventory.keys.add(KeyId.Blue);

      player_die(player, null, null, 10, { x: 0, y: 0, z: 0 }, DamageMod.LAVA, sys);

      expect(player.client!.inventory.armor).toBeNull();
      expect(player.client!.inventory.keys.size).toBe(0);

      const res = T_Damage(
        player,
        null,
        null,
        { x: 0, y: 0, z: 1 },
        player.origin,
        { x: 0, y: 0, z: 1 },
        10,
        0,
        0,
        DamageMod.LAVA,
        sys.timeSeconds,
        undefined,
        { sys },
      );
      expect(res?.asave).toBe(0);
      expect(res?.take).toBe(10);
    });

    it('preserves keys and currentWeapon while clearing armor and ownedWeapons in v321 coop', () => {
      const { game } = createTestGame({ coop: true });
      const sys = game.entities;
      setRuleset(sys, 'v321');
      Object.defineProperty(sys, 'coop', { value: true, configurable: true });

      const player = spawnEntity(sys, createPlayerEntityFactory({
        health: 0,
        origin: { x: 0, y: 0, z: 0 },
      }));
      player.client!.inventory.armor = { armorType: ArmorType.BODY, armorCount: 100 };
      player.client!.inventory.keys.add(KeyId.Blue);
      player.client!.inventory.currentWeapon = 4; // WeaponId.Grenades / non-blaster held weapon
      player.client!.inventory.ownedWeapons.add(4);

      player_die(player, null, null, 10, { x: 0, y: 0, z: 0 }, DamageMod.LAVA, sys);

      expect(player.client!.inventory.armor).toBeNull();
      expect(player.client!.inventory.keys.has(KeyId.Blue)).toBe(true);
      expect(player.client!.inventory.ownedWeapons.size).toBe(0);
      expect(player.client!.inventory.currentWeapon).toBe(4);
    });

    it('does not clear armor in rerelease', () => {
      const { game } = createTestGame();
      const sys = game.entities;

      const player = spawnEntity(sys, createPlayerEntityFactory({
        health: 0,
        origin: { x: 0, y: 0, z: 0 },
      }));
      player.client!.inventory.armor = { armorType: ArmorType.COMBAT, armorCount: 50 };

      player_die(player, null, null, 10, { x: 0, y: 0, z: 0 }, DamageMod.LAVA, sys);

      expect(player.client!.inventory.armor).toEqual({ armorType: ArmorType.COMBAT, armorCount: 50 });
    });
  });
});

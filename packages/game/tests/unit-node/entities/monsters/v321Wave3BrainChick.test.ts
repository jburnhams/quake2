import { describe, expect, it, vi } from 'vitest';
import { ServerCommand, TempEntity } from '@quake2ts/shared';
import { createTestContext } from '@quake2ts/test-utils';
import { AIFlags } from '../../../../src/ai/constants.js';
import { T_Damage, type Damageable } from '../../../../src/combat/damage.js';
import { DamageFlags } from '../../../../src/combat/damageFlags.js';
import { DamageMod } from '../../../../src/combat/damageMods.js';
import { ServerFlags } from '../../../../src/entities/entity.js';
import { SP_monster_brain } from '../../../../src/entities/monsters/brain.js';
import { SP_monster_chick } from '../../../../src/entities/monsters/chick.js';
import { ItemId } from '../../../../src/items/itemlist.js';

function createRulesetContext(ruleset: 'v321' | 'rerelease') {
  const context = createTestContext({ seed: 321 });
  Object.defineProperty(context.entities, 'ruleset', { value: ruleset });
  return context;
}

describe('v3.21 Wave-3 brain and chick', () => {
  describe('monster_brain', () => {
    it('omits monsterinfo.attack in v321', () => {
      const ctx = createRulesetContext('v321');
      const brain = ctx.entities.spawn();

      SP_monster_brain(brain, ctx);

      expect(brain.monsterinfo.attack).toBeUndefined();
      expect(brain.monsterinfo.melee).toBeTypeOf('function');
    });

    it('sets monsterinfo.attack in rerelease', () => {
      const ctx = createRulesetContext('rerelease');
      const brain = ctx.entities.spawn();

      SP_monster_brain(brain, ctx);

      expect(brain.monsterinfo.attack).toBeTypeOf('function');
      expect(brain.monsterinfo.melee).toBeTypeOf('function');
    });

    it('uses MELEE_DISTANCE_321 (80) in v321 and MELEE_DISTANCE (50) in rerelease for claw and tentacle hits', () => {
      const runMelee = (ruleset: 'v321' | 'rerelease', enemyX: number) => {
        const ctx = createRulesetContext(ruleset);
        const brain = ctx.entities.spawn();
        SP_monster_brain(brain, ctx);
        brain.origin = { x: 0, y: 0, z: 0 };
        brain.angles = { x: 0, y: 0, z: 0 };
        brain.absmin = { x: -16, y: -16, z: -24 };
        brain.absmax = { x: 16, y: 16, z: 32 };
        brain.size = { x: 32, y: 32, z: 56 };
        ctx.entities.linkentity(brain);

        const enemy = ctx.entities.spawn();
        enemy.takedamage = true;
        enemy.svflags = ServerFlags.Monster;
        enemy.origin = { x: enemyX, y: 0, z: 0 };
        enemy.mins = { x: -16, y: -16, z: -24 };
        enemy.maxs = { x: 16, y: 16, z: 32 };
        enemy.absmin = { x: enemyX - 16, y: -16, z: -24 };
        enemy.absmax = { x: enemyX + 16, y: 16, z: 32 };
        enemy.size = { x: 32, y: 32, z: 56 };
        enemy.health = 200;
        enemy.mass = 200;
        ctx.entities.linkentity(enemy);
        brain.enemy = enemy;

        vi.spyOn(ctx.entities, 'trace').mockReturnValue({
          allsolid: false,
          startsolid: false,
          fraction: 0.5,
          endpos: { ...enemy.origin },
          plane: null,
          surfaceFlags: 0,
          contents: 0,
          ent: enemy,
        });

        // attack1 (melee_right/left): frandom <= 0.5 -> frames[7] hit_right, frames[11] hit_left
        vi.spyOn(ctx.entities.rng, 'frandom').mockReturnValueOnce(0.1);
        brain.monsterinfo.melee!(brain);
        const attack1 = brain.monsterinfo.current_move!;
        const hpBeforeRight = enemy.health;
        attack1.frames[7].think!(brain, ctx.entities);
        const rightHit = enemy.health < hpBeforeRight;
        const hpBeforeLeft = enemy.health;
        attack1.frames[11].think!(brain, ctx.entities);
        const leftHit = enemy.health < hpBeforeLeft;

        // attack2 (tentacle): frandom > 0.5 -> frames[6] brain_tentacle_attack
        vi.spyOn(ctx.entities.rng, 'frandom').mockReturnValueOnce(0.9);
        brain.monsterinfo.melee!(brain);
        const attack2 = brain.monsterinfo.current_move!;
        const hpBeforeTentacle = enemy.health;
        attack2.frames[6].think!(brain, ctx.entities);
        const tentacleHit = enemy.health < hpBeforeTentacle;

        return { rightHit, leftHit, tentacleHit };
      };

      expect(runMelee('v321', 70)).toEqual({ rightHit: true, leftHit: true, tentacleHit: true });
      expect(runMelee('v321', 85)).toEqual({ rightHit: false, leftHit: false, tentacleHit: false });
      expect(runMelee('rerelease', 77)).toEqual({ rightHit: true, leftHit: true, tentacleHit: true });
      expect(runMelee('rerelease', 100)).toEqual({ rightHit: false, leftHit: false, tentacleHit: false });
    });

    it('skips brain_shrink in v321 and shrinks corpse in rerelease', () => {
      for (const [roll, frameIdx] of [[0.1, 3], [0.9, 2]] as const) {
        const v321 = createRulesetContext('v321');
        const v321Brain = v321.entities.spawn();
        SP_monster_brain(v321Brain, v321);
        v321Brain.health = -10;
        vi.spyOn(v321.entities.rng, 'frandom').mockReturnValueOnce(roll);
        v321Brain.die!(v321Brain, null, null, 10, { x: 0, y: 0, z: 0 }, DamageMod.BLASTER);
        v321Brain.monsterinfo.current_move!.frames[frameIdx].think!(v321Brain, v321.entities);
        expect(v321Brain.maxs.z).toBe(32);
        expect(v321Brain.svflags & ServerFlags.DeadMonster).toBe(0);

        const rr = createRulesetContext('rerelease');
        const rrBrain = rr.entities.spawn();
        SP_monster_brain(rrBrain, rr);
        rrBrain.health = -10;
        vi.spyOn(rr.entities.rng, 'frandom').mockReturnValueOnce(roll);
        rrBrain.die!(rrBrain, null, null, 10, { x: 0, y: 0, z: 0 }, DamageMod.BLASTER);
        rrBrain.monsterinfo.current_move!.frames[frameIdx].think!(rrBrain, rr.entities);
        expect(rrBrain.maxs.z).toBe(0);
        expect(rrBrain.svflags & ServerFlags.DeadMonster).toBe(ServerFlags.DeadMonster);
      }
    });
  });

  describe('CheckPowerArmor (g_combat.c:213-253)', () => {
    function hitPowerArmor(
      ruleset: 'v321' | 'rerelease',
      powerArmorType: ItemId,
      power: number,
      damage: number,
      dflags: number,
    ) {
      const ctx = createRulesetContext(ruleset);
      ctx.entities.beginFrame(1.0);
      const target = ctx.entities.spawn();
      target.takedamage = true;
      target.svflags = ServerFlags.Monster;
      target.health = 100;
      target.origin = { x: 0, y: 0, z: 0 };
      target.angles = { x: 0, y: 0, z: 0 };
      target.monsterinfo.power_armor_type = powerArmorType;
      target.monsterinfo.power_armor_power = power;

      const attacker = ctx.entities.spawn();
      target.enemy = attacker;

      const multicastSpy = vi.spyOn(ctx.entities, 'multicast');
      const res = T_Damage(
        target as unknown as Damageable,
        attacker as unknown as Damageable,
        attacker as unknown as Damageable,
        { x: -1, y: 0, z: 0 },
        { x: 10, y: 0, z: 0 },
        { x: 1, y: 0, z: 0 },
        damage,
        0,
        dflags,
        DamageMod.BLASTER,
        1.0,
        multicastSpy,
        undefined,
        ctx.entities,
      );
      return {
        res,
        power: target.monsterinfo.power_armor_power,
        powerarmorTime: target.powerarmor_time,
        sparks: multicastSpy.mock.calls.some(
          (call) => call[2] === ServerCommand.temp_entity && call[3] === TempEntity.SCREEN_SPARKS,
        ),
      };
    }

    it('drops rerelease damage=max(1) clamp on power screen hits in v321 while still sparking and setting powerarmor_time', () => {
      const v321 = hitPowerArmor('v321', ItemId.IT_ITEM_POWER_SCREEN, 10, 2, 0);
      expect(v321.res?.psave).toBe(0);
      expect(v321.res?.take).toBe(2);
      expect(v321.power).toBe(10);
      expect(v321.sparks).toBe(true);
      expect(v321.powerarmorTime).toBe(1.2);

      const rr = hitPowerArmor('rerelease', ItemId.IT_ITEM_POWER_SCREEN, 10, 2, 0);
      expect(rr.res?.psave).toBe(1);
      expect(rr.res?.take).toBe(1);
      expect(rr.power).toBe(9);
      expect(rr.sparks).toBe(true);
      expect(rr.powerarmorTime).toBe(1.2);
    });

    it('omits rerelease energy halving and power_used clamps on power shield in v321', () => {
      const v321Energy = hitPowerArmor('v321', ItemId.IT_ITEM_POWER_SHIELD, 4, 9, DamageFlags.ENERGY);
      expect(v321Energy.res?.psave).toBe(6);
      expect(v321Energy.res?.take).toBe(3);
      expect(v321Energy.power).toBe(1);

      const rrEnergy = hitPowerArmor('rerelease', ItemId.IT_ITEM_POWER_SHIELD, 4, 9, DamageFlags.ENERGY);
      expect(rrEnergy.res?.psave).toBe(4);
      expect(rrEnergy.res?.take).toBe(5);
      expect(rrEnergy.power).toBe(0);

      const v321Small = hitPowerArmor('v321', ItemId.IT_ITEM_POWER_SHIELD, 5, 2, 0);
      expect(v321Small.res?.psave).toBe(1);
      expect(v321Small.res?.take).toBe(1);
      expect(v321Small.power).toBe(5);

      const rrSmall = hitPowerArmor('rerelease', ItemId.IT_ITEM_POWER_SHIELD, 5, 2, 0);
      expect(rrSmall.res?.psave).toBe(1);
      expect(rrSmall.res?.take).toBe(1);
      expect(rrSmall.power).toBe(3);
    });
  });

  describe('monster_chick', () => {
    for (const ruleset of ['v321', 'rerelease'] as const) {
      it(`checks AIFlags.StandGround rather than AIFlags.SoundTarget in chick_run (${ruleset})`, () => {
        const ctx = createRulesetContext(ruleset);
        const chick = ctx.entities.spawn();
        SP_monster_chick(chick, ctx);

        // AIFlags.SoundTarget (4) must not trigger the stand-ground early return.
        chick.monsterinfo.aiflags = AIFlags.SoundTarget;
        chick.monsterinfo.run!(chick);
        expect(chick.monsterinfo.current_move?.firstframe).toBe(181); // start_run_move
        chick.monsterinfo.run!(chick);
        expect(chick.monsterinfo.current_move?.firstframe).toBe(191); // run_move

        // AIFlags.StandGround (1) must return to stand_move.
        chick.monsterinfo.aiflags = AIFlags.StandGround;
        chick.monsterinfo.run!(chick);
        expect(chick.monsterinfo.current_move?.firstframe).toBe(121); // stand_move
      });

      it(`checks AIFlags.StandGround rather than AIFlags.SoundTarget in chick_fidget (${ruleset})`, () => {
        const ctx = createRulesetContext(ruleset);
        const chick = ctx.entities.spawn();
        SP_monster_chick(chick, ctx);
        const fidgetThink = chick.monsterinfo.current_move!.frames[29].think!;
        const frandomSpy = vi.spyOn(ctx.entities.rng, 'frandom');

        // AIFlags.StandGround blocks fidgeting.
        frandomSpy.mockReturnValueOnce(0.1);
        chick.monsterinfo.aiflags = AIFlags.StandGround;
        fidgetThink(chick, ctx.entities);
        expect(chick.monsterinfo.current_move?.firstframe).toBe(121); // stand_move
        expect(frandomSpy).not.toHaveBeenCalled();

        // AIFlags.SoundTarget does not block fidgeting.
        frandomSpy.mockReturnValueOnce(0.3);
        chick.monsterinfo.aiflags = AIFlags.SoundTarget;
        fidgetThink(chick, ctx.entities);
        expect(chick.monsterinfo.current_move?.firstframe).toBe(151); // fidget_move
      });
    }

    it('allows chick_fidget with an enemy in v321 and blocks it in rerelease', () => {
      const v321 = createRulesetContext('v321');
      const v321Chick = v321.entities.spawn();
      SP_monster_chick(v321Chick, v321);
      v321Chick.enemy = v321.entities.spawn();
      const v321Fidget = v321Chick.monsterinfo.current_move!.frames[29].think!;
      vi.spyOn(v321.entities.rng, 'frandom').mockReturnValueOnce(0.3);

      v321Fidget(v321Chick, v321.entities);
      expect(v321Chick.monsterinfo.current_move?.firstframe).toBe(151); // fidget_move

      const rr = createRulesetContext('rerelease');
      const rrChick = rr.entities.spawn();
      SP_monster_chick(rrChick, rr);
      rrChick.enemy = rr.entities.spawn();
      const rrFidget = rrChick.monsterinfo.current_move!.frames[29].think!;
      const rrFrandomSpy = vi.spyOn(rr.entities.rng, 'frandom').mockReturnValueOnce(0.1);

      rrFidget(rrChick, rr.entities);
      expect(rrChick.monsterinfo.current_move?.firstframe).toBe(121); // stand_move
      expect(rrFrandomSpy).not.toHaveBeenCalled();
    });
  });
});

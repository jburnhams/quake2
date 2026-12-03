import { describe, expect, it, beforeEach, vi } from 'vitest';
import { createTestContext, spawnEntity, createEntityFactory, createPlayerEntityFactory } from '@quake2ts/test-utils';
import { CONTENTS_WATER, ServerCommand, SoundChannel } from '@quake2ts/shared';
import { T_Damage, type Damageable } from '../../../src/combat/damage.js';
import { EntityDamageFlags } from '../../../src/combat/damageFlags.js';
import { DamageMod } from '../../../src/combat/damageMods.js';
import type { Entity } from '../../../src/entities/entity.js';
import { ANIM_PAIN, FRAME_pain101, FRAME_pain201, FRAME_pain301 } from '../../../src/entities/player_anim.js';
import { G_AddBlend, P_DamageFeedback, SV_CalcBlend, viewBlend, type Blend } from '../../../src/player/feedback.js';
import { STAT_FLASHES, playerStats } from '../../../src/player/hud.js';
import { angleVectorsF } from '../../../src/player/view.js';
import { P_WorldEffects } from '../../../src/player/worldEffects.js';

const ZERO = { x: 0, y: 0, z: 0 };

describe('the damage a player takes in a frame (T_Damage, P_DamageFeedback, SV_CalcBlend)', () => {
  let context: ReturnType<typeof createTestContext>;
  let player: Entity;
  let attacker: Entity;
  const sys = () => context.entities;
  const hit = (damage: number, knockback = 0, dflags = 0, from: Entity = attacker) =>
    T_Damage(player as unknown as Damageable, from as unknown as Damageable, from as unknown as Damageable, { x: -1, y: 0, z: 0 }, player.origin, ZERO, damage, knockback, dflags, DamageMod.UNKNOWN, sys().timeSeconds, undefined, undefined, sys());
  const feedback = () => {
    const { forward, right } = angleVectorsF(player.client!.v_angle ?? ZERO);
    P_DamageFeedback(player, forward, right, sys());
  };

  beforeEach(() => {
    context = createTestContext();
    player = spawnEntity(context.entities, createPlayerEntityFactory({ origin: { ...ZERO }, angles: { ...ZERO } }));
    player.client!.v_angle = { ...ZERO };
    player.air_finished = context.entities.timeSeconds + 12; // out of the water
    attacker = spawnEntity(context.entities, createEntityFactory({ classname: 'monster_soldier', origin: { x: 100, y: 0, z: 0 } }));
  });

  it('adds up what the player took, and where it came from, for the end of the frame', () => {
    hit(10, 5);
    hit(4, 3);
    const c = player.client!;
    expect(c.damage_blood).toBe(14);
    expect(c.damage_knockback).toBe(8);
    expect(c.damage_from).toEqual(player.origin);
    // an indicator takes the next hit within 32 units of its source: these struck the player 100 away
    expect(c.pending_damage_indicators).toEqual([
      { from: { x: 100, y: 0, z: 0 }, health: 10, armor: 0, power: 0 },
      { from: { x: 100, y: 0, z: 0 }, health: 4, armor: 0, power: 0 },
    ]);
  });

  it('does not count the killing blow', () => {
    hit(500);
    expect(player.client!.damage_blood ?? 0).toBe(0);
  });

  it('counts what god mode stops as saved by armor, and still knocks the player back', () => {
    player.flags |= EntityDamageFlags.GODMODE;
    hit(20, 50);
    expect(player.health).toBe(100);
    expect(player.client!.damage_armor).toBe(20);
    expect(player.velocity.x).toBeLessThan(0);
  });

  it('flashes the health number, starts a pain animation and plays a pain sound by health', () => {
    player.health = 60;
    hit(10);
    const sound = context.entities.sound as unknown as { mock: { calls: unknown[][] } };
    sound.mock.calls.length = 0;
    feedback();
    const c = player.client!;
    expect(playerStats(player)[STAT_FLASHES]).toBe(1);
    expect(c.anim_priority).toBe(ANIM_PAIN);
    // the three pain animations take turns (G_SetClientFrame steps onto the first frame)
    expect([FRAME_pain101 - 1, FRAME_pain201 - 1, FRAME_pain301 - 1]).toContain(player.frame);
    const pain = sound.mock.calls.find((call) => String(call[2]).startsWith('*pain'));
    expect(pain?.[1]).toBe(SoundChannel.Voice);
    expect(pain?.[2]).toMatch(/^\*pain75_[12]\.wav$/); // health 50 after the hit
    // and the totals are cleared
    expect(c.damage_blood).toBe(0);
    expect(c.pending_damage_indicators).toEqual([]);
  });

  it('waits 700 ms before the next pain sound', () => {
    hit(10);
    feedback();
    const sound = context.entities.sound as unknown as { mock: { calls: unknown[][] } };
    sound.mock.calls.length = 0;
    hit(10);
    feedback();
    expect(sound.mock.calls.some((call) => String(call[2]).startsWith('*pain'))).toBe(false);
  });

  it('turns health damage into a red blend of at least 0.6 alpha a point, clamped to 0.4', () => {
    hit(3);
    feedback();
    // count is raised to 10, so 0.6, clamped to 0.4
    expect(player.client!.damage_alpha).toBeCloseTo(0.4, 5);
    expect(player.client!.damage_blend![0]).toBeCloseTo(1, 5);
    expect(player.client!.damage_blend![1]).toBeCloseTo(0, 5);
  });

  it('kicks the view away from the hit: pitch for a hit in front, roll for one from the right', () => {
    hit(10, 10);
    player.client!.damage_from = { x: 16, y: 0, z: 0 }; // struck on the front
    feedback();
    // kick = 10 * 100 / health 90 = 11.1; struck straight ahead
    expect(player.client!.v_dmg_pitch).toBeCloseTo(-(1000 / 90) * 0.3, 4);
    expect(player.client!.v_dmg_roll).toBeCloseTo(0, 4);

    attacker.origin = { x: 0, y: -100, z: 0 }; // the right of a player facing east
    player.client!.damage_knockback = 10;
    player.client!.damage_blood = 10;
    player.client!.damage_from = { x: 0, y: -100, z: 0 };
    feedback();
    expect(player.client!.v_dmg_roll).toBeCloseTo((1000 / 90) * 0.3, 4);
  });

  it('hands the cgame an indicator pointing at each source', () => {
    hit(10);
    feedback();
    const [indicator] = player.client!.damage_indicators!;
    expect(indicator!.direction.x).toBeCloseTo(1, 5);
  });

  it('sends svc_damage: the count, then each hit as damage / 3 with its type bits and the way it came', () => {
    const unicast = vi.spyOn(sys(), 'unicast');
    hit(30);
    feedback();
    // 30 health: 10 in the low five bits, 0x20 for health; the direction points from the source
    expect(unicast).toHaveBeenCalledWith(player, false, ServerCommand.damage, 1, 10 | 0x20, expect.objectContaining({ x: -1 }));
  });

  it('draws the damage blend and fades it by 0.6 a second', () => {
    player.client!.damage_alpha = 0.4;
    player.client!.damage_blend = [1, 0, 0];
    SV_CalcBlend(player, sys());
    const ps = player.client!.ps as unknown as { damage_blend: Blend; screen_blend: Blend };
    expect(ps.damage_blend[0]).toBeCloseTo(1, 5);
    expect(ps.damage_blend[3]).toBeCloseTo(0.4, 5);
    expect(ps.screen_blend).toEqual([0, 0, 0, 0]);
    expect(player.client!.damage_alpha).toBeCloseTo(0.4 - 0.015, 5);
  });

  it('tints the screen blue for quad damage, flickering in its last three seconds', () => {
    player.client!.quad_time = sys().timeSeconds + 10;
    SV_CalcBlend(player, sys());
    const ps = () => player.client!.ps as unknown as { screen_blend: Blend };
    expect(ps().screen_blend[2]).toBeCloseTo(1, 5);
    expect(ps().screen_blend[3]).toBeCloseTo(0.08, 5);
    player.client!.quad_time = sys().timeSeconds + 2.6; // 600 ms into a second: off
    SV_CalcBlend(player, sys());
    expect(ps().screen_blend[3]).toBe(0);
  });

  it('darkens the view as the air runs out', () => {
    player.air_finished = sys().timeSeconds + 4.5;
    SV_CalcBlend(player, sys());
    const ps = player.client!.ps as unknown as { damage_blend: Blend };
    expect(ps.damage_blend[3]).toBeCloseTo(0.5, 5);
  });
});

describe('G_AddBlend', () => {
  it('mixes a colour over a blend by its alpha', () => {
    const v: Blend = [0, 0, 1, 0.5];
    G_AddBlend(1, 0, 0, 0.5, v);
    expect(v[3]).toBeCloseTo(0.75, 6);
    expect(v[0]).toBeCloseTo(1 / 3, 6);
    expect(v[2]).toBeCloseTo(2 / 3, 6);
  });
});

describe('P_WorldEffects', () => {
  let context: ReturnType<typeof createTestContext>;
  let player: Entity;
  const now = () => context.entities.timeSeconds;

  beforeEach(() => {
    context = createTestContext();
    player = spawnEntity(context.entities, createPlayerEntityFactory({ origin: { ...ZERO } }));
  });

  it('gives the player 12 seconds of air out of the water', () => {
    P_WorldEffects(player, context.entities);
    expect(player.air_finished).toBeCloseTo(now() + 12, 6);
    expect(player.dmg).toBe(2);
  });

  it('gives 10 seconds of air under water with a rebreather or an envirosuit', () => {
    player.waterlevel = 3;
    player.watertype = CONTENTS_WATER;
    player.client!.breather_time = now() + 10;
    P_WorldEffects(player, context.entities);
    expect(player.air_finished).toBeCloseTo(now() + 10, 6);
  });

  it('plays the splash on going in, and drowns the player once the air is gone', () => {
    player.waterlevel = 3;
    player.watertype = CONTENTS_WATER;
    player.air_finished = now() - 1;
    player.dmg = 2;
    P_WorldEffects(player, context.entities);
    const sounds = (context.entities.sound as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((c) => c[2]);
    expect(sounds).toContain('player/watr_in.wav');
    expect(sounds).toContain('player/watr_un.wav');
    // 2 more each second, as drowning goes on
    expect(player.health).toBe(96);
    expect(player.client!.next_drown_time).toBeCloseTo(now() + 1, 6);
  });

  it('lets lava burn three points a water level every 100 ms', () => {
    player.waterlevel = 1;
    player.watertype = 8; // CONTENTS_LAVA
    P_WorldEffects(player, context.entities);
    expect(player.health).toBe(97);
    P_WorldEffects(player, context.entities);
    expect(player.health).toBe(97);
  });
});


describe('viewBlend', () => {
  it('is the screen blend with the damage blend mixed over it, as 3.21 sends one ps.blend', () => {
    expect(viewBlend(undefined)).toEqual([0, 0, 0, 0]);
    expect(viewBlend({ screen_blend: [0, 0, 1, 0.3] })).toEqual([0, 0, 1, 0.3]);
    const both = viewBlend({ screen_blend: [0, 0, 1, 0.5], damage_blend: [1, 0, 0, 0.5] });
    expect(both[3]).toBeCloseTo(0.75);
    expect(both[0]).toBeCloseTo(1 / 3);
    expect(both[2]).toBeCloseTo(2 / 3);
  });
});

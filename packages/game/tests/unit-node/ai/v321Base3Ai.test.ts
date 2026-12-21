import { describe, expect, it } from 'vitest';
import { ai_checkattack, FindTarget } from '../../../src/ai/g_ai.js';
import { AIFlags } from '../../../src/ai/constants.js';
import { PlayerNoise, PNOISE_SELF } from '../../../src/ai/noise.js';
import { floorWorld } from './floorWorld.js';

const soldier = (x: number, angle = 0) =>
  `{ "classname" "monster_soldier" "origin" "${x} 0 40" "angle" "${angle}" }`;

describe('v3.21 base3 AI parity', () => {
  it('ai_checkattack preserves StandGround | TempStandGround and sets self.show_hostile while SoundTarget is active in v321, then clears both when expired', () => {
    const { entities, spawned, run, player } = floorWorld(soldier(0, 0), { ruleset: 'v321' });
    run(0.1);
    const m = spawned[0]!;
    const p = player({ x: 200, y: 0, z: 24 });
    PlayerNoise(p, { x: 200, y: 0, z: 24 }, PNOISE_SELF, entities);
    const sound = p.client!.sound_entity!;

    const movetarget = entities.spawn();
    m.movetarget = movetarget;
    m.enemy = sound;
    m.goalentity = sound;
    m.show_hostile = 0;
    sound.show_hostile = 0;
    sound.teleport_time = entities.timeSeconds;
    m.monsterinfo.aiflags |= AIFlags.SoundTarget | AIFlags.StandGround | AIFlags.TempStandGround;

    // Non-expired SoundTarget: returns false, preserves StandGround | TempStandGround,
    // and sets self.show_hostile (not enemy.show_hostile).
    expect(ai_checkattack(m, 200, entities)).toBe(false);
    expect(m.monsterinfo.aiflags & (AIFlags.StandGround | AIFlags.TempStandGround)).toBe(
      AIFlags.StandGround | AIFlags.TempStandGround,
    );
    expect(m.monsterinfo.aiflags & AIFlags.SoundTarget).toBe(AIFlags.SoundTarget);
    expect(m.show_hostile).toBe(entities.timeSeconds + 1);
    expect(sound.show_hostile).toBe(0);

    // Expired SoundTarget (> 5s): restores goalentity to movetarget and clears SoundTarget,
    // StandGround, and TempStandGround.
    sound.teleport_time = entities.timeSeconds - 5.1;
    ai_checkattack(m, 200, entities);
    expect(m.goalentity).toBe(movetarget);
    expect(m.monsterinfo.aiflags & (AIFlags.SoundTarget | AIFlags.StandGround | AIFlags.TempStandGround)).toBe(0);
  });

  it('ai_checkattack keeps rerelease clearing TempStandGround on entry and setting enemy.show_hostile', () => {
    const { entities, spawned, run, player } = floorWorld(soldier(0, 0), { ruleset: 'rerelease' });
    run(0.1);
    const m = spawned[0]!;
    const p = player({ x: 200, y: 0, z: 24 });
    PlayerNoise(p, { x: 200, y: 0, z: 24 }, PNOISE_SELF, entities);
    const sound = p.client!.sound_entity!;

    m.enemy = sound;
    m.goalentity = sound;
    m.show_hostile = 0;
    sound.show_hostile = 0;
    sound.teleport_time = entities.timeSeconds;
    m.monsterinfo.aiflags |= AIFlags.SoundTarget | AIFlags.StandGround | AIFlags.TempStandGround;

    expect(ai_checkattack(m, 200, entities)).toBe(false);
    expect(m.monsterinfo.aiflags & (AIFlags.StandGround | AIFlags.TempStandGround)).toBe(0);
    expect(m.show_hostile).toBe(0);
    expect(sound.show_hostile).toBe(entities.timeSeconds + 1);
  });

  it('FindTarget returns true in v321 when client === self.enemy even with light_level === 0, while ignoring light_level <= 5 when client !== self.enemy', () => {
    const { entities, spawned, run, player } = floorWorld(soldier(0, 0), { ruleset: 'v321' });
    run(0.1);
    const m = spawned[0]!;
    const p = player({ x: 200, y: 0, z: 24 });

    // Unfiltered sight_client still hits the light_level <= 5 check when client !== self.enemy.
    p.light_level = 0;
    m.enemy = null;
    expect(FindTarget(m, entities)).toBe(false);
    p.light_level = 5;
    expect(FindTarget(m, entities)).toBe(false);

    // When client === self.enemy, FindTarget returns true immediately even when light_level === 0.
    p.light_level = 0;
    m.enemy = p;
    expect(FindTarget(m, entities)).toBe(true);

    // Even out of front cone and in darkness, sight_client is still unfiltered before client === self.enemy.
    p.origin = { x: -200, y: 0, z: 24 };
    p.show_hostile = 0;
    entities.linkentity(p);
    expect(FindTarget(m, entities)).toBe(true);

    // With client !== self.enemy and light_level > 5 in front, FindTarget acquires the player.
    m.enemy = null;
    p.origin = { x: 200, y: 0, z: 24 };
    p.light_level = 6;
    entities.linkentity(p);
    expect(FindTarget(m, entities)).toBe(true);
    expect(m.enemy).toBe(p);
  });

  it('FindTarget rotates the unfiltered candidate across co-op players between frames in v321', () => {
    const { entities, spawned, run, player } = floorWorld(soldier(0, 0), { ruleset: 'v321' });
    run(0.1);
    const m = spawned[0]!;
    const p1 = player({ x: -200, y: 0, z: 24 });
    p1.light_level = 0;

    const p2 = entities.spawn();
    p2.classname = 'player';
    p2.client = { ...p1.client! };
    p2.svflags = p1.svflags;
    p2.solid = p1.solid;
    p2.mins = { ...p1.mins };
    p2.maxs = { ...p1.maxs };
    p2.viewheight = p1.viewheight;
    p2.origin = { x: 200, y: 0, z: 24 };
    p2.light_level = 128;
    p2.health = 100;
    p2.inUse = true;
    entities.linkentity(p2);
    if (entities.maxClients > 0 && p2.index > entities.maxClients) {
      Object.defineProperty(entities, 'maxClients', { value: p2.index, configurable: true });
    }

    // At least one of two consecutive 0.1s frames selects p2 instead of permanently sticking on p1.
    let acquiredP2 = false;
    for (let i = 0; i < 2; i++) {
      m.enemy = null;
      if (FindTarget(m, entities) && m.enemy === p2) {
        acquiredP2 = true;
        break;
      }
      run(0.1);
    }
    expect(acquiredP2).toBe(true);
  });
});

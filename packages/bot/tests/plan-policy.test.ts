import { describe, expect, it } from 'vitest';
import { AmmoType, WeaponId } from '@quake2ts/shared';
import { DeadFlag, ServerFlags, Solid } from '@quake2ts/game';
import { act, DEFAULT_POLICY, legDone, searchRoute, type Track, type TrackLeg } from '../src/plan/index.js';
import type { BotCmd, BotSim } from '../src/sim/index.js';

const vec = (x = 0, y = 0, z = 0) => ({ x, y, z });

/** A sim of just what the follower reads, recording what it sends. */
function fakeSim(entities: object[] = [], counts: Record<number, number> = {}, weapons: WeaponId[] = []) {
  const sent: { cmd: BotCmd; commands: readonly string[] }[] = [];
  const player = {
    origin: vec(), velocity: vec(), viewheight: 22, groundentity: null,
    client: { inventory: { currentWeapon: WeaponId.Blaster, ownedWeapons: new Set(weapons), ammo: { counts } } },
  };
  const sim = {
    ticks: 0,
    look: (pitch: number, yaw: number) => vec(pitch, yaw),
    step: (cmd: BotCmd, commands: readonly string[]) => sent.push({ cmd, commands }),
    host: {
      player,
      map: {
        game: {
          trace: () => ({ fraction: 1, startsolid: false, ent: null }),
          entities: { level: {}, forEachEntity: (f: (e: object) => void) => entities.forEach(f) },
        },
      },
    },
  } as unknown as BotSim;
  return { sim, sent, player };
}

const track = (kind: 'ladder' | 'swim' | 'walk', z: number, legs: TrackLeg[] = []): Track => ({
  points: [
    { position: [0, 0, 0], crouched: false, kind: 'walk', length: 0 },
    { position: [32, 0, z], crouched: false, kind, length: 32 },
  ],
  legs,
  length: 32,
});

const leg = (action: TrackLeg['action'], classname: string): TrackLeg => ({ action, classname, entity: 1, model: '*1', target: [0, 0, 0], end: 1 });

describe('follower', () => {
  it.each([
    ['ladder', 64, 300],
    ['swim', 64, 300],
    ['swim', -64, -300],
    ['swim', 0, 10],
    ['walk', 0, 0],
  ] as const)('moves vertically on a %s step to z=%i', (kind, z, upmove) => {
    const { sim, sent } = fakeSim();
    act(sim, track(kind, z), { index: 0, leg: 0 }, { ...DEFAULT_POLICY, range: 0 });
    expect(sent[0]!.cmd.upmove).toBe(upmove);
  });

  it.each([
    [1, 'use shotgun'],
    [2, 'use super shotgun'],
  ])('with %i shells asks to %s', (shells, command) => {
    const monster = {
      inUse: true, svflags: ServerFlags.Monster, deadflag: DeadFlag.Alive, health: 30, solid: Solid.BoundingBox,
      origin: vec(100), velocity: vec(), mins: vec(-16, -16, -24), maxs: vec(16, 16, 32),
    };
    const { sim, sent } = fakeSim([monster], { [AmmoType.Shells]: shells }, [WeaponId.Blaster, WeaponId.Shotgun, WeaponId.SuperShotgun]);
    act(sim, track('walk', 0), { index: 0, leg: 0 }, DEFAULT_POLICY);
    expect(sent[0]!.commands).toEqual([command]);
  });

  it('counts a trigger once the player has set it off, not for standing in it', () => {
    const trigger = { inUse: true, classname: 'trigger_multiple', model: '*1', solid: Solid.Trigger, activator: null as object | null };
    const { sim, player } = fakeSim([trigger]);
    expect(legDone(sim, leg('touch', 'trigger_multiple'))).toBe(false);
    trigger.activator = player;
    expect(legDone(sim, leg('touch', 'trigger_multiple'))).toBe(true);
  });

  it('refuses, before playing, a route it cannot follow', () => {
    const { sim } = fakeSim();
    expect(() => searchRoute(sim, { points: [], legs: [], length: 0 })).toThrow('no route');
    expect(() => searchRoute(sim, track('walk', 0, [leg('shoot', 'func_button')]))).toThrow('cannot do yet');
  });
});

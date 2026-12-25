// The /play input mapping against the real game: LocalHost runs demo1 in Node, and the usercmd
// the page builds from held keys must make the player jump (and crouch), as it does in the original.
import { describe, expect, it } from 'vitest';
import { LocalHost } from '@quake2ts/server';
import { PakArchive } from '@quake2ts/formats';
import type { BspMap } from '@quake2ts/engine';
import { applyDmFallbackSpawn, toUserCommand } from '../src/play/session';
import { demoPak } from './setup';

function start(): LocalHost {
  const pak = PakArchive.fromArrayBuffer('pak.pak', demoPak.buffer.slice(demoPak.byteOffset, demoPak.byteOffset + demoPak.byteLength) as ArrayBuffer);
  const host = new LocalHost({ readFile: (p) => (pak.getEntry(p) ? pak.readFile(p) : undefined) });
  host.command('map demo1');
  host.run(1); // settle onto the floor
  return host;
}

const input = (...keys: string[]) => ({ keys: new Set(keys), attack: false, pitch: 0, yaw: 0 });

describe('playing demo1', () => {
  it('sets the jump and crouch buttons from space and C', () => {
    expect(toUserCommand(input('Space')).buttons & (1 << 3)).toBeTruthy();
    expect(toUserCommand(input('KeyC')).buttons & (1 << 4)).toBeTruthy();
    expect(toUserCommand(input()).buttons).toBe(0);
    // Both held: upmove cancels, but each button stays set, as pmove reads them separately.
    const both = toUserCommand(input('Space', 'KeyC'));
    expect(both.upmove).toBe(0);
    expect(both.buttons).toBe((1 << 3) | (1 << 4));
  });

  it('jumps when space is held, once until it is let go', () => {
    const host = start();
    const floor = host.player!.origin.z;
    let peak = floor;
    for (let i = 0; i < 20; i++) {
      host.frame(toUserCommand(input('Space')));
      peak = Math.max(peak, host.player!.origin.z);
    }
    expect(peak - floor).toBeGreaterThan(30);
    // Still holding space after landing: no second jump.
    for (let i = 0; i < 40; i++) host.frame(toUserCommand(input('Space')));
    const landed = host.player!.origin.z;
    let again = landed;
    for (let i = 0; i < 10; i++) {
      host.frame(toUserCommand(input('Space')));
      again = Math.max(again, host.player!.origin.z);
    }
    expect(again).toBe(landed);
  });

  it('crouches while C is held', () => {
    const host = start();
    const standing = host.player!.maxs.z;
    for (let i = 0; i < 5; i++) host.frame(toUserCommand(input('KeyC')));
    expect(host.player!.maxs.z).toBeLessThan(standing);
  });

  it('places walkaround players at info_player_deathmatch when info_player_start is absent', () => {
    const host = start();
    const dmOnlyBsp = {
      entities: {
        raw: '',
        entities: [
          { classname: 'worldspawn', properties: {} },
          { classname: 'info_player_deathmatch', properties: { origin: '128 256 64', angle: '90' } },
        ],
      },
    } as unknown as BspMap;
    expect(applyDmFallbackSpawn(host, dmOnlyBsp)).toBe(true);
    expect(host.player!.origin.x).toBeCloseTo(128, 0);
    expect(host.player!.origin.y).toBeCloseTo(256, 0);
    expect(host.player!.angles.y).toBeCloseTo(90, 0);

    const spBsp = {
      entities: {
        raw: '',
        entities: [
          { classname: 'info_player_start', properties: { origin: '0 0 0' } },
          { classname: 'info_player_deathmatch', properties: { origin: '128 256 64', angle: '90' } },
        ],
      },
    } as unknown as BspMap;
    expect(applyDmFallbackSpawn(host, spBsp)).toBe(false);

    const teamOnlyBsp = {
      entities: {
        raw: '',
        entities: [
          { classname: 'info_player_intermission', properties: { origin: '999 999 999', angle: '180' } },
          { classname: 'info_player_team1', properties: { origin: '-64 128 32', angle: '45' } },
        ],
      },
    } as unknown as BspMap;
    expect(applyDmFallbackSpawn(host, teamOnlyBsp)).toBe(true);
    expect(host.player!.origin.x).toBeCloseTo(-64, 0);
    expect(host.player!.origin.y).toBeCloseTo(128, 0);
    expect(host.player!.angles.y).toBeCloseTo(45, 0);
  });
});

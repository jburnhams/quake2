import { describe, it, expect, vi } from 'vitest';
import { ServerCommand, TempEntity } from '@quake2ts/shared';
import { Weapon_ChainFist, weapon_chainfist_fire } from '../../../../src/combat/weapons/p_weapon.js';
import { Entity } from '../../../../src/entities/entity.js';
import { EntitySystem } from '../../../../src/entities/system.js';
import { WeaponStateEnum } from '../../../../src/combat/weapons/state.js';
import { createPlayerInventory, WeaponId } from '../../../../src/inventory/playerInventory.js';

vi.mock('../../../../src/ai/noise.js', () => ({ PlayerNoise: vi.fn(), PNOISE_WEAPON: 1 }));

function setup() {
  const entity = new Entity(1);
  entity.client = {
    inventory: createPlayerInventory({ weapons: [WeaponId.ChainFist], currentWeapon: WeaponId.ChainFist }),
    weaponstate: WeaponStateEnum.WEAPON_FIRING,
    gun_frame: 11,
    buttons: 1,
    latched_buttons: 0,
    weapon_think_time: 0,
    v_angle: { x: 0, y: 0, z: 0 },
    kick_angles: { x: 0, y: 0, z: 0 },
    kick_origin: { x: 0, y: 0, z: 0 },
    pm_flags: 0,
  } as never;
  const sys = {
    timeSeconds: 100,
    deathmatch: false,
    ruleset: 'rerelease',
    sound: vi.fn(),
    unicast: vi.fn(),
    multicast: vi.fn(),
    soundIndex: vi.fn((name: string) => (name.includes('idle') ? 7 : 8)),
    findInBox: vi.fn(() => []),
    trace: vi.fn((_s, _mi, _ma, end) => ({ fraction: 1, endpos: end, ent: null, allsolid: false, startsolid: false })),
    rng: { frandom: vi.fn(() => 0.9), irandom: vi.fn(() => 1) },
  } as unknown as EntitySystem;
  return { entity, sys };
}

describe('Chainfist', () => {
  it('jumps from frame 12 to 14 while attack is held', () => {
    const { entity, sys } = setup();
    weapon_chainfist_fire(entity, sys);
    expect(entity.client!.gun_frame).toBe(14);
  });

  it('winds down at once when attack is let go at the end of a loop', () => {
    const { entity, sys } = setup();
    entity.client!.gun_frame = 13;
    entity.client!.buttons = 0;
    weapon_chainfist_fire(entity, sys);
    expect(entity.client!.gun_frame).toBe(33);
  });

  it('idles with the saw sound and smokes to its owner', () => {
    const { entity, sys } = setup();
    entity.client!.weaponstate = WeaponStateEnum.WEAPON_READY;
    entity.client!.gun_frame = 42;
    entity.client!.buttons = 0;
    entity.client!.weapon_think_time = 1000;
    vi.mocked(sys.rng.frandom).mockReturnValue(0.1);
    Weapon_ChainFist(entity, sys);
    expect(entity.client!.weapon_sound).toBe(7);
    expect(sys.unicast).toHaveBeenCalledWith(entity, false, ServerCommand.temp_entity, TempEntity.CHAINFIST_SMOKE, expect.anything());
  });
});

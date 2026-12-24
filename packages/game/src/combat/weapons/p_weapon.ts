/**
 * The view weapons, ported from the rerelease p_weapon.cpp: each weapon's think (its Weapon_Generic,
 * Weapon_Repeating or Throw_Generic call with the frame tables) and its fire function, with
 * G_RemoveAmmo and Weapon_PowerupSound. The quad multiplies damage (and kick) here, when the shot is
 * made, from the state Weapon_RunThink set (fireState). Muzzle flashes carry MZ_SILENCED while the
 * silencer has shots.
 *
 * Not ported: lag compensation (G_LagCompensate is for deathmatch), CTF's strength and haste techs,
 * and the disruptor (Weapon_Beta_Disintegrator).
 */
import { ATTN_NORM, MZ_BFG, MZ_BFG2, MZ_BLASTER, MZ_CHAINGUN1, MZ_GRENADE, MZ_HYPERBLASTER, MZ_ETF_RIFLE, MZ_ETF_RIFLE_2, MZ_HEATBEAM, MZ_IONRIPPER, MZ_MACHINEGUN, MZ_PHALANX, MZ_PHALANX2, MZ_PROX, MZ_RAILGUN, MZ_ROCKET, MZ_SHOTGUN,
  MZ_SSHOTGUN, MZ_TRACKER, MASK_PROJECTILE, CONTENTS_PLAYER, PlayerButton, PmFlag, ServerCommand, TempEntity, type Vec3 } from '@quake2ts/shared';
import { PlayerNoise, PNOISE_WEAPON } from '../../ai/noise.js';
import type { Entity } from '../../entities/entity.js';
import { EntityEffects, EntityFlags } from '../../entities/enums.js';
import { ServerFlags, Solid } from '../../entities/entity.js';
import { ANIM_ATTACK, ANIM_REVERSED, FRAME_attack1, FRAME_attack8, FRAME_crattak1, FRAME_crattak3, FRAME_crattak9, FRAME_wave01,
  FRAME_wave08 } from '../../entities/player_anim.js';
import { fadd, fAngleVectors, fdot, flength, fnormalized, fscale, fsub } from '../../fvec.js';
import { randomTime } from '../../entities/monsters/support.js';
import { T_Damage } from '../damage.js';
import { DamageFlags } from '../damageFlags.js';
import { CanDamage } from '../radius.js';
import { createBlasterBolt, fire_grenade, fire_grenade321, fire_grenade2, fire_rocket } from '../../entities/projectiles.js';
import { fire_bfg } from '../../entities/bfg.js';
import { fire_tracker } from '../../entities/tracker.js';
import { fire_flechette } from '../../entities/flechette.js';
import { fire_prox } from '../../entities/projectiles/prox.js';
import { fire_tesla } from '../../entities/projectiles/tesla.js';
import { fire_trap } from '../../entities/projectiles/trap.js';
import { fire_ionripper, fire_plasma } from '../../entities/xatrix.js';
import type { EntitySystem } from '../../entities/system.js';
import type { GameExports } from '../../index.js';
import { MulticastType } from '../../imports.js';
import { ITEMLIST, ItemId, type ItemDef } from '../../items/itemlist.js';
import { G_CheckPowerArmor } from '../../player/commands.js';
import { itemCount, itemOfWeapon, setItemCount } from '../../player/hud.js';
import { angleVectorsF, MODELINDEX_PLAYER, P_AddWeaponKick } from '../../player/view.js';
import { DamageMod } from '../damageMods.js';
import { fire_bullet, fire_heatbeam, fire_rail, fire_shotgun } from '../lead.js';
import { Weapon_Generic, Weapon_Generic321, Weapon_PowerupSound, Weapon_Repeating, Weapon_SetFinished } from './animation.js';

export { Weapon_PowerupSound };
import { Weapon_AnimationTime } from './common.js';
import { P_ProjectShot } from './projectSource.js';
import { fireState } from './runThink.js';
import { WeaponStateEnum } from './state.js';
import { ChangeWeapon, NoAmmoWeaponChange } from './switching.js';
import { saveables } from '../../save/saveable.js';

const f = Math.fround;
const PIf = f(Math.PI);
const CHAN_AUTO = 0;
const CHAN_WEAPON = 1;
const ATTN_IDLE = 2;
const BUTTON_ATTACK = PlayerButton.Attack;
const CENTER_HANDED = 2;
/** COOP_DAMAGE_FIRING_TIME */
const COOP_DAMAGE_FIRING_TIME = 2.5;

// g_local.h
export const DEFAULT_BULLET_HSPREAD = 300;
export const DEFAULT_BULLET_VSPREAD = 500;
export const DEFAULT_SHOTGUN_HSPREAD = 1000;
export const DEFAULT_SHOTGUN_VSPREAD = 500;
export const DEFAULT_DEATHMATCH_SHOTGUN_COUNT = 12;
export const DEFAULT_SHOTGUN_COUNT = 12;
export const DEFAULT_SSHOTGUN_COUNT = 20;
/** GRENADE_TIMER, GRENADE_MINSPEED, GRENADE_MAXSPEED */
const GRENADE_TIMER_MS = 3000;
const GRENADE_MINSPEED = 400;
const GRENADE_MAXSPEED = 800;

/** Times are seconds on a millisecond clock (gtime_t). */
const ms = (t: number | null | undefined) => Math.round((t ?? 0) * 1000);
const at = (now: number, seconds: number) => Math.round((now + seconds) * 1000) / 1000;

/** pers.weapon as the rerelease item (its ammo, quantity and quantity_warn). */
function weaponItem(ent: Entity): ItemDef | undefined {
  return ITEMLIST[itemOfWeapon(ent.client?.inventory.currentWeapon)] ?? undefined;
}

/** pers.inventory[pers.weapon->ammo] */
function ammoCount(ent: Entity): number {
  const item = weaponItem(ent);
  return item?.ammo ? itemCount(ent, item.ammo) : 0;
}

/** client->v_forward: set from v_angle as the move ends (ClientThink). */
const vForward = (ent: Entity) => angleVectorsF(ent.client!.v_angle ?? ent.angles).forward;
const scaled = (v: Vec3, s: number): Vec3 => ({ x: f(v.x * s), y: f(v.y * s), z: f(v.z * s) });

/** P_ProjectSource: the gun's spot and the direction to what the crosshair is on. */
function projectSource(ent: Entity, angles: Vec3, offset: Vec3, sys: EntitySystem) {
  return P_ProjectShot(sys as unknown as GameExports, ent, angles, offset);
}

/** svc_muzzleflash for the shooter, silenced while the silencer has shots. */
function muzzleflash(ent: Entity, flash: number, sys: EntitySystem): void {
  sys.multicast(ent.origin, MulticastType.Pvs, ServerCommand.muzzleflash, ent.index, flash | fireState.is_silenced);
}

/** The body's firing animation, with the machinegun's and hyperblaster's random first frame. */
function attackAnimation(ent: Entity, back: number): void {
  const client = ent.client!;
  client.anim_priority = ANIM_ATTACK;
  if (client.pm_flags & PmFlag.Ducked) {
    ent.frame = FRAME_crattak1 - back;
    client.anim_end = FRAME_crattak9;
  } else {
    ent.frame = FRAME_attack1 - back;
    client.anim_end = FRAME_attack8;
  }
  client.anim_time = 0;
}

/** (int) (frandom() + 0.25f): one in four shots start a frame early. */
const randomBack = (sys: EntitySystem) => Math.trunc(f(sys.rng.frandom() + 0.25));

/** G_RemoveAmmo: the weapon's ammo down by `quantity` (its item's quantity), the low ammo warning, and the power armour's cells. */
export function G_RemoveAmmo(ent: Entity, sys: EntitySystem, quantity?: number): void {
  const item = weaponItem(ent);
  if (!item?.ammo) return;
  // G_CheckInfiniteAmmo: only with g_infinite_ammo or instagib
  const count = itemCount(ent, item.ammo);
  const preWarning = count <= item.quantity_warn;
  setItemCount(ent, item.ammo, count - (quantity ?? item.quantity));
  const postWarning = itemCount(ent, item.ammo) <= item.quantity_warn;
  if (!preWarning && postWarning) sys.localSound(ent, null, ent, CHAN_AUTO, 'weapons/lowammo.wav', 1, ATTN_NORM, 0);
  if (item.ammo === ItemId.IT_AMMO_CELLS) G_CheckPowerArmor(ent, sys);
}

// ======================================================================
// GRENADE

/** weapon_grenade_fire: thrown faster the longer it was held, up to 62.5 degrees up. */
export function weapon_grenade_fire(ent: Entity, held: boolean, sys: EntitySystem): void {
  const client = ent.client!;
  let damage = 125;
  const radius = f(damage + 40);
  if (fireState.is_quad) damage *= fireState.damage_multiplier;

  // Paril: kill sideways angle on grenades; limit upwards angle so you don't throw behind you
  // (Classic v3.21 uses raw pitch without the -62.5 deg clamp.)
  const v = client.v_angle ?? ent.angles;
  const pitch = sys.ruleset === 'v321' ? v.x : Math.max(-62.5, v.x);
  const { start, dir } = projectSource(ent, { x: pitch, y: v.y, z: v.z }, { x: 2, y: 0, z: -14 }, sys);

  const timerMs = ms(client.grenade_time) - ms(sys.timeSeconds);
  const speed = Math.trunc(ent.health <= 0
    ? GRENADE_MINSPEED
    : Math.min(f(GRENADE_MINSPEED + f(f(f(GRENADE_TIMER_MS - timerMs) / 1000) * f((GRENADE_MAXSPEED - GRENADE_MINSPEED) / f(GRENADE_TIMER_MS / 1000)))),
      GRENADE_MAXSPEED));

  client.grenade_time = 0;

  fire_grenade2(ent, start, dir, damage, speed, timerMs / 1000, radius, held, sys);

  G_RemoveAmmo(ent, sys, 1);
}

/**
 * Throw_Generic: a weapon thrown from the hand. Attack primes it (the prime sound, then the primed
 * hiss held at FRAME_THROW_HOLD); letting go throws it, and holding it past the fuse (EXPLODE)
 * blows it up in the hand. Dying drops what is held.
 */
export function Throw_Generic(
  ent: Entity, FRAME_FIRE_LAST: number, FRAME_IDLE_LAST: number, FRAME_PRIME_SOUND: number, prime_sound: string | null,
  FRAME_THROW_HOLD: number, FRAME_THROW_FIRE: number, pause_frames: readonly number[] | null, EXPLODE: boolean, primed_sound: string | null,
  fire: (ent: Entity, held: boolean, sys: EntitySystem) => void, extra_idle_frame: boolean, sys: EntitySystem,
): void {
  const client = ent.client!;
  const now = sys.timeSeconds;
  const reached = (t: number | null | undefined) => ms(t) <= ms(now);

  // when we die, just toss what we had in our hands.
  if (ent.health <= 0) {
    fire(ent, true, sys);
    return;
  }

  const FRAME_IDLE_FIRST = FRAME_FIRE_LAST + 1;

  if (client.newWeapon && client.weaponstate === WeaponStateEnum.WEAPON_READY) {
    if (reached(client.weapon_think_time)) {
      ChangeWeapon(ent, undefined, sys);
      client.weapon_think_time = now + Weapon_AnimationTime(ent);
    }
    return;
  }

  if (client.weaponstate === WeaponStateEnum.WEAPON_ACTIVATING) {
    if (reached(client.weapon_think_time)) {
      client.weaponstate = WeaponStateEnum.WEAPON_READY;
      client.gun_frame = extra_idle_frame ? FRAME_IDLE_LAST + 1 : FRAME_IDLE_FIRST;
      client.weapon_think_time = now + Weapon_AnimationTime(ent);
      Weapon_SetFinished(ent, now);
    }
    return;
  }

  if (client.weaponstate === WeaponStateEnum.WEAPON_READY) {
    const requestFiring = client.weapon_fire_buffered || !!(((client.latched_buttons ?? 0) | client.buttons) & BUTTON_ATTACK);
    if (requestFiring && reached(client.weapon_fire_finished)) {
      client.latched_buttons = (client.latched_buttons ?? 0) & ~BUTTON_ATTACK;
      if (ammoCount(ent)) {
        client.gun_frame = 1;
        client.weaponstate = WeaponStateEnum.WEAPON_FIRING;
        client.grenade_time = 0;
        client.weapon_think_time = now + Weapon_AnimationTime(ent);
      } else {
        NoAmmoWeaponChange(ent, sys);
      }
      return;
    } else if (reached(client.weapon_think_time)) {
      client.weapon_think_time = now + Weapon_AnimationTime(ent);
      if (client.gun_frame >= FRAME_IDLE_LAST) {
        client.gun_frame = FRAME_IDLE_FIRST;
        return;
      }
      if (pause_frames) {
        for (const frame of pause_frames) {
          if (client.gun_frame === frame && sys.rng.irandom(16)) return;
        }
      }
      client.gun_frame++;
    }
    return;
  }

  if (client.weaponstate === WeaponStateEnum.WEAPON_FIRING) {
    client.last_firing_time = now + COOP_DAMAGE_FIRING_TIME;

    if (reached(client.weapon_think_time)) {
      if (prime_sound && client.gun_frame === FRAME_PRIME_SOUND) sys.sound(ent, CHAN_WEAPON, prime_sound, 1, ATTN_NORM, 0);

      // [Paril-KEX] dualfire/time accel
      let grenadeWait = 1;
      if (fireState.is_quadfire) grenadeWait *= 0.5;

      if (client.gun_frame === FRAME_THROW_HOLD) {
        if (!client.grenade_time && !client.grenade_finished_time) client.grenade_time = at(now, GRENADE_TIMER_MS / 1000 + 0.2);

        if (primed_sound && !client.grenade_blew_up) client.weapon_sound = sys.soundIndex(primed_sound);

        // they waited too long, detonate it in their hand
        if (EXPLODE && !client.grenade_blew_up && ms(now) >= ms(client.grenade_time)) {
          Weapon_PowerupSound(ent, sys);
          client.weapon_sound = 0;
          fire(ent, true, sys);
          client.grenade_blew_up = true;
          client.grenade_finished_time = at(now, grenadeWait);
        }

        if (client.buttons & BUTTON_ATTACK) {
          client.weapon_think_time = at(now, 0.001);
          return;
        }

        if (client.grenade_blew_up) {
          if (ms(now) >= ms(client.grenade_finished_time)) {
            client.gun_frame = FRAME_FIRE_LAST;
            client.grenade_blew_up = false;
            client.weapon_think_time = now + Weapon_AnimationTime(ent);
          } else {
            return;
          }
        } else {
          client.gun_frame++;

          Weapon_PowerupSound(ent, sys);
          client.weapon_sound = 0;
          fire(ent, false, sys);

          if (!EXPLODE || !client.grenade_blew_up) client.grenade_finished_time = at(now, grenadeWait);

          // VWep animations screw up corpses
          if (!ent.deadflag && ent.modelindex === MODELINDEX_PLAYER && ent.health > 0) {
            if (client.pm_flags & PmFlag.Ducked) {
              client.anim_priority = ANIM_ATTACK;
              ent.frame = FRAME_crattak1 - 1;
              client.anim_end = FRAME_crattak3;
            } else {
              client.anim_priority = ANIM_ATTACK | ANIM_REVERSED;
              ent.frame = FRAME_wave08;
              client.anim_end = FRAME_wave01;
            }
            client.anim_time = 0;
          }
        }
      }

      client.weapon_think_time = now + Weapon_AnimationTime(ent);

      if (client.gun_frame === FRAME_FIRE_LAST && ms(now) < ms(client.grenade_finished_time)) return;

      client.gun_frame++;

      if (client.gun_frame === FRAME_IDLE_FIRST) {
        client.grenade_finished_time = 0;
        client.weaponstate = WeaponStateEnum.WEAPON_READY;
        client.weapon_fire_buffered = false;
        Weapon_SetFinished(ent, now);

        if (extra_idle_frame) client.gun_frame = FRAME_IDLE_LAST + 1;

        // Paril: if we ran out of the throwable, switch so we don't appear to be holding one that we can't throw
        if (!ammoCount(ent)) {
          NoAmmoWeaponChange(ent);
          ChangeWeapon(ent, undefined, sys);
        }
      }
    }
  }
}

export function Weapon_Grenade(ent: Entity, sys: EntitySystem): void {
  if (sys.ruleset === 'v321') return Weapon_Grenade321(ent, sys);
  Throw_Generic(ent, 15, 48, 5, 'weapons/hgrena1b.wav', 11, 12, [29, 34, 39, 48], true, 'weapons/hgrenc1b.wav', weapon_grenade_fire, true, sys);
  // [Paril-KEX] skip the duped frame
  if (ent.client!.gun_frame === 1) ent.client!.gun_frame = 2;
}

// ======================================================================
// GRENADE LAUNCHER

export function weapon_grenadelauncher_fire(ent: Entity, sys: EntitySystem): void {
  let damage = 120;
  const radius = f(damage + 40);
  if (fireState.is_quad) damage *= fireState.damage_multiplier;

  // Paril: kill sideways angle on grenades; limit upwards angle so you don't fire it behind you
  const v = ent.client!.v_angle ?? ent.angles;
  if (sys.ruleset === 'v321') {
    // 3.21 weapon_grenadelauncher_fire: from (8, 8, viewheight - 8) along the view, no pitch clamp, 600 at 2.5 s
    const shot = projectSource(ent, v, { x: 8, y: 8, z: -8 }, sys);
    P_AddWeaponKick(ent, scaled(vForward(ent), -2), { x: -1, y: 0, z: 0 }, sys);
    fire_grenade321(ent, shot.start, shot.dir, damage, 600, 2.5, radius, sys);
    muzzleflash(ent, MZ_GRENADE, sys);
    PlayerNoise(ent, shot.start, PNOISE_WEAPON, sys);
    G_RemoveAmmo(ent, sys);
    return;
  }
  const { start, dir } = projectSource(ent, { x: Math.max(-62.5, v.x), y: v.y, z: v.z }, { x: 8, y: 0, z: -8 }, sys);

  P_AddWeaponKick(ent, scaled(vForward(ent), -2), { x: -1, y: 0, z: 0 }, sys);

  // the C's arguments are evaluated right to left (gcc and MSVC): up_adjust's random first
  const up_adjust = f(200 + f(sys.rng.crandomOpen() * 10));
  const right_adjust = f(sys.rng.crandomOpen() * 10);
  fire_grenade(ent, start, dir, damage, 600, 2.5, radius, right_adjust, up_adjust, false, sys);

  muzzleflash(ent, MZ_GRENADE, sys);
  PlayerNoise(ent, start, PNOISE_WEAPON, sys);
  G_RemoveAmmo(ent, sys);
}

export function Weapon_GrenadeLauncher(ent: Entity, sys: EntitySystem): void {
  Weapon_Generic(ent, 5, 16, 59, 64, [34, 51, 59], [6], (e) => weapon_grenadelauncher_fire(e, sys), sys);
}

// ======================================================================
// ROCKET

export function Weapon_RocketLauncher_Fire(ent: Entity, sys: EntitySystem): void {
  // 3.21: 100 + (int) (random() * 20.0)
  let damage = sys.ruleset === 'v321' ? 100 + Math.trunc(f(sys.rng.frandom() * 20)) : sys.rng.irandomRange(100, 120);
  let radius_damage = 120;
  const damage_radius = 120;
  if (fireState.is_quad) {
    damage *= fireState.damage_multiplier;
    radius_damage *= fireState.damage_multiplier;
  }

  const { start, dir } = projectSource(ent, ent.client!.v_angle ?? ent.angles, { x: 8, y: 8, z: -8 }, sys);
  fire_rocket(ent, start, dir, damage, 650, damage_radius, radius_damage, sys);

  P_AddWeaponKick(ent, scaled(vForward(ent), -2), { x: -1, y: 0, z: 0 }, sys);

  muzzleflash(ent, MZ_ROCKET, sys);
  PlayerNoise(ent, start, PNOISE_WEAPON, sys);
  G_RemoveAmmo(ent, sys);
}

export function Weapon_RocketLauncher(ent: Entity, sys: EntitySystem): void {
  Weapon_Generic(ent, 4, 12, 50, 54, [25, 33, 42, 50], [5], (e) => Weapon_RocketLauncher_Fire(e, sys), sys);
}

// ======================================================================
// BLASTER / HYPERBLASTER

export function Blaster_Fire(ent: Entity, g_offset: Vec3, damage: number, hyper: boolean, effect: number, sys: EntitySystem): void {
  if (fireState.is_quad) damage *= fireState.damage_multiplier;

  const offset = { x: f(24 + g_offset.x), y: f(8 + g_offset.y), z: f(-8 + g_offset.z) };
  const { start, dir } = projectSource(ent, ent.client!.v_angle ?? ent.angles, offset, sys);

  if (hyper && sys.ruleset !== 'v321') {
    const angles = { x: f(sys.rng.crandom() * f(0.7)), y: f(sys.rng.crandom() * f(0.7)), z: f(sys.rng.crandom() * f(0.7)) };
    P_AddWeaponKick(ent, scaled(vForward(ent), -2), angles, sys);
  } else {
    P_AddWeaponKick(ent, scaled(vForward(ent), -2), { x: -1, y: 0, z: 0 }, sys);
  }

  // let the regular blaster projectiles travel a bit faster because it is a completely useless gun
  const speed = hyper || sys.ruleset === 'v321' ? 1000 : 1500;

  createBlasterBolt(sys, ent, start, dir, damage, speed, hyper ? DamageMod.HYPERBLASTER : DamageMod.BLASTER, effect);

  muzzleflash(ent, hyper ? MZ_HYPERBLASTER : MZ_BLASTER, sys);
  PlayerNoise(ent, start, PNOISE_WEAPON, sys);
}

export function Weapon_Blaster_Fire(ent: Entity, sys: EntitySystem): void {
  // give the blaster 15 across the board instead of just in dm (3.21: 15 in deathmatch, 10 otherwise)
  Blaster_Fire(ent, { x: 0, y: 0, z: 0 }, sys.ruleset === 'v321' && !sys.deathmatch ? 10 : 15, false, EntityEffects.Blaster, sys);
}

export function Weapon_Blaster(ent: Entity, sys: EntitySystem): void {
  Weapon_Generic(ent, 4, 8, 52, 55, [19, 32], [5], (e) => Weapon_Blaster_Fire(e, sys), sys);
}

export function Weapon_HyperBlaster_Fire(ent: Entity, sys: EntitySystem): void {
  const client = ent.client!;

  // start on frame 6
  if (client.gun_frame > 20) client.gun_frame = 6;
  else client.gun_frame++;

  // if we reached end of loop, have ammo & holding attack, reset loop; otherwise play wind down
  if (client.gun_frame === 12) {
    if (ammoCount(ent) && client.buttons & BUTTON_ATTACK) client.gun_frame = 6;
    else sys.sound(ent, CHAN_AUTO, 'weapons/hyprbd1a.wav', 1, ATTN_NORM, 0);
  }

  // play weapon sound for firing loop
  if (client.gun_frame >= 6 && client.gun_frame <= 11) client.weapon_sound = sys.soundIndex('weapons/hyprbl1a.wav');
  else client.weapon_sound = 0;

  // fire frames
  const requestFiring = client.weapon_fire_buffered || !!(client.buttons & BUTTON_ATTACK);
  if (requestFiring && client.gun_frame >= 6 && client.gun_frame <= 11) {
    client.weapon_fire_buffered = false;

    if (!ammoCount(ent)) {
      NoAmmoWeaponChange(ent, sys);
      return;
    }

    const rotation = f(f(f((client.gun_frame - 5) * 2) * PIf) / 6);
    const offset = { x: f(-4 * f(Math.sin(rotation))), y: f(4 * f(Math.cos(rotation))), z: 0 };

    const damage = sys.deathmatch ? 15 : 20;
    Blaster_Fire(ent, offset, damage, true, client.gun_frame % 4 ? 0 : EntityEffects.HyperBlaster, sys);
    Weapon_PowerupSound(ent, sys);

    G_RemoveAmmo(ent, sys);

    attackAnimation(ent, randomBack(sys));
  }
}

export function Weapon_HyperBlaster(ent: Entity, sys: EntitySystem): void {
  if (sys.ruleset === 'v321') return Weapon_Generic321(ent, 5, 20, 49, 53, [], [6, 7, 8, 9, 10, 11], (e) => HyperBlaster_Fire321(e, sys), sys, true);
  Weapon_Repeating(ent, 5, 20, 49, 53, null, (e) => Weapon_HyperBlaster_Fire(e, sys), sys);
}

// ======================================================================
// MACHINEGUN / CHAINGUN

export function Machinegun_Fire(ent: Entity, sys: EntitySystem): void {
  const client = ent.client!;
  let damage = 8;
  let kick = 2;

  if (!(client.buttons & BUTTON_ATTACK)) {
    client.machinegun_shots = 0;
    client.gun_frame = 6;
    return;
  }

  client.gun_frame = client.gun_frame === 4 ? 5 : 4;

  if (ammoCount(ent) < 1) {
    client.gun_frame = 6;
    NoAmmoWeaponChange(ent, sys);
    return;
  }

  if (fireState.is_quad) {
    damage *= fireState.damage_multiplier;
    kick *= fireState.damage_multiplier;
  }

  const kickOrigin = { x: 0, y: 0, z: 0 };
  const kickAngles = { x: 0, y: 0, z: 0 };
  for (const axis of ['x', 'y', 'z'] as const) {
    kickOrigin[axis] = f(sys.rng.crandom() * f(0.35));
    kickAngles[axis] = f(sys.rng.crandom() * f(0.7));
  }
  P_AddWeaponKick(ent, kickOrigin, kickAngles, sys);

  // Paril: kill sideways angle on hitscan
  const { start, dir } = projectSource(ent, client.v_angle ?? ent.angles, { x: 0, y: 0, z: -8 }, sys);
  fire_bullet(ent, start, dir, damage, kick, DEFAULT_BULLET_HSPREAD, DEFAULT_BULLET_VSPREAD, DamageMod.MACHINEGUN, sys);
  Weapon_PowerupSound(ent, sys);

  muzzleflash(ent, MZ_MACHINEGUN, sys);
  PlayerNoise(ent, start, PNOISE_WEAPON, sys);
  G_RemoveAmmo(ent, sys);

  attackAnimation(ent, randomBack(sys));
}

export function Weapon_Machinegun(ent: Entity, sys: EntitySystem): void {
  if (sys.ruleset === 'v321') return Weapon_Generic321(ent, 3, 5, 45, 49, [23, 45], [4, 5], (e) => Machinegun_Fire321(e, sys), sys, true);
  Weapon_Repeating(ent, 3, 5, 45, 49, [23, 45], (e) => Machinegun_Fire(e, sys), sys);
}

export function Chaingun_Fire(ent: Entity, sys: EntitySystem): void {
  const client = ent.client!;
  let damage = sys.deathmatch ? 6 : 8;
  let kick = 2;

  if (client.gun_frame > 31) {
    client.gun_frame = 5;
    sys.sound(ent, CHAN_AUTO, 'weapons/chngnu1a.wav', 1, ATTN_IDLE, 0);
  } else if (client.gun_frame === 14 && !(client.buttons & BUTTON_ATTACK)) {
    client.gun_frame = 32;
    client.weapon_sound = 0;
    return;
  } else if (client.gun_frame === 21 && client.buttons & BUTTON_ATTACK && ammoCount(ent)) {
    client.gun_frame = 15;
  } else {
    client.gun_frame++;
  }

  if (client.gun_frame === 22) {
    client.weapon_sound = 0;
    sys.sound(ent, CHAN_AUTO, 'weapons/chngnd1a.wav', 1, ATTN_IDLE, 0);
  }

  if (client.gun_frame < 5 || client.gun_frame > 21) return;

  client.weapon_sound = sys.soundIndex('weapons/chngnl1a.wav');

  attackAnimation(ent, client.gun_frame & 1);

  let shots: number;
  if (client.gun_frame <= 9) shots = 1;
  else if (client.gun_frame <= 14) shots = client.buttons & BUTTON_ATTACK ? 2 : 1;
  else shots = 3;

  shots = Math.min(shots, ammoCount(ent));

  if (!shots) {
    NoAmmoWeaponChange(ent, sys);
    return;
  }

  if (fireState.is_quad) {
    damage *= fireState.damage_multiplier;
    kick *= fireState.damage_multiplier;
  }

  const kickOrigin = { x: 0, y: 0, z: 0 };
  const kickAngles = { x: 0, y: 0, z: 0 };
  for (const axis of ['x', 'y', 'z'] as const) {
    kickOrigin[axis] = f(sys.rng.crandom() * f(0.35));
    kickAngles[axis] = f(sys.rng.crandom() * f(0.5 + f(shots * f(0.15))));
  }
  P_AddWeaponKick(ent, kickOrigin, kickAngles, sys);

  const angles = client.v_angle ?? ent.angles;
  let { start } = projectSource(ent, angles, { x: 0, y: 0, z: -8 }, sys);

  for (let i = 0; i < shots; i++) {
    // get start / end positions; Paril: kill sideways angle on hitscan
    const r = f(sys.rng.crandom() * 4);
    const u = f(sys.rng.crandom() * 4);
    const shot = projectSource(ent, angles, { x: 0, y: r, z: f(u + -8) }, sys);
    start = shot.start;
    fire_bullet(ent, shot.start, shot.dir, damage, kick, DEFAULT_BULLET_HSPREAD, DEFAULT_BULLET_VSPREAD, DamageMod.CHAINGUN, sys);
  }

  Weapon_PowerupSound(ent, sys);

  muzzleflash(ent, MZ_CHAINGUN1 + shots - 1, sys);
  PlayerNoise(ent, start, PNOISE_WEAPON, sys);
  G_RemoveAmmo(ent, sys, shots);
}

export function Weapon_Chaingun(ent: Entity, sys: EntitySystem): void {
  if (sys.ruleset === 'v321') return Weapon_Generic321(ent, 4, 31, 61, 64, [38, 43, 51, 61], [5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21], (e) => Chaingun_Fire321(e, sys), sys, true);
  Weapon_Repeating(ent, 4, 31, 61, 64, [38, 43, 51, 61], (e) => Chaingun_Fire(e, sys), sys);
}

// ======================================================================
// SHOTGUN / SUPERSHOTGUN

export function weapon_shotgun_fire(ent: Entity, sys: EntitySystem): void {
  let damage = 4;
  let kick = 8;

  // Paril: kill sideways angle on hitscan
  // 3.21 fires from (0, 8, viewheight - 8) along the view
  const { start, dir } = projectSource(ent, ent.client!.v_angle ?? ent.angles, { x: 0, y: sys.ruleset === 'v321' ? 8 : 0, z: -8 }, sys);

  P_AddWeaponKick(ent, scaled(vForward(ent), -2), { x: -2, y: 0, z: 0 }, sys);

  if (fireState.is_quad) {
    damage *= fireState.damage_multiplier;
    kick *= fireState.damage_multiplier;
  }

  const count = sys.deathmatch ? DEFAULT_DEATHMATCH_SHOTGUN_COUNT : DEFAULT_SHOTGUN_COUNT;
  fire_shotgun(ent, start, dir, damage, kick, 500, 500, count, DamageMod.SHOTGUN, sys);

  muzzleflash(ent, MZ_SHOTGUN, sys);
  PlayerNoise(ent, start, PNOISE_WEAPON, sys);
  G_RemoveAmmo(ent, sys);
}

export function Weapon_Shotgun(ent: Entity, sys: EntitySystem): void {
  Weapon_Generic(ent, 7, 18, 36, 39, [22, 28, 34], [8], (e) => weapon_shotgun_fire(e, sys), sys);
}

export function weapon_supershotgun_fire(ent: Entity, sys: EntitySystem): void {
  let damage = 6;
  let kick = 12;

  if (fireState.is_quad) {
    damage *= fireState.damage_multiplier;
    kick *= fireState.damage_multiplier;
  }

  const view = ent.client!.v_angle ?? ent.angles;
  if (sys.ruleset === 'v321') {
    // 3.21: one start, from the view (0, 8, viewheight - 8); the two barrels turn 5 degrees each way
    const base = projectSource(ent, view, { x: 0, y: 8, z: -8 }, sys);
    const left = fAngleVectors({ x: view.x, y: f(view.y - 5), z: view.z }).forward;
    fire_shotgun(ent, base.start, left, damage, kick, DEFAULT_SHOTGUN_HSPREAD, DEFAULT_SHOTGUN_VSPREAD, DEFAULT_SSHOTGUN_COUNT / 2, DamageMod.SSHOTGUN, sys);
    const rightDir = fAngleVectors({ x: view.x, y: f(view.y + 5), z: view.z }).forward;
    fire_shotgun(ent, base.start, rightDir, damage, kick, DEFAULT_SHOTGUN_HSPREAD, DEFAULT_SHOTGUN_VSPREAD, DEFAULT_SSHOTGUN_COUNT / 2, DamageMod.SSHOTGUN, sys);
    P_AddWeaponKick(ent, scaled(vForward(ent), -2), { x: -2, y: 0, z: 0 }, sys);
    muzzleflash(ent, MZ_SSHOTGUN, sys);
    PlayerNoise(ent, base.start, PNOISE_WEAPON, sys);
    G_RemoveAmmo(ent, sys);
    return;
  }
  // Paril: kill sideways angle on hitscan
  let shot = projectSource(ent, { x: view.x, y: f(view.y - 5), z: view.z }, { x: 0, y: 0, z: -8 }, sys);
  fire_shotgun(ent, shot.start, shot.dir, damage, kick, DEFAULT_SHOTGUN_HSPREAD, DEFAULT_SHOTGUN_VSPREAD, DEFAULT_SSHOTGUN_COUNT / 2, DamageMod.SSHOTGUN, sys);
  shot = projectSource(ent, { x: view.x, y: f(view.y + 5), z: view.z }, { x: 0, y: 0, z: -8 }, sys);
  fire_shotgun(ent, shot.start, shot.dir, damage, kick, DEFAULT_SHOTGUN_HSPREAD, DEFAULT_SHOTGUN_VSPREAD, DEFAULT_SSHOTGUN_COUNT / 2, DamageMod.SSHOTGUN, sys);

  P_AddWeaponKick(ent, scaled(vForward(ent), -2), { x: -2, y: 0, z: 0 }, sys);

  muzzleflash(ent, MZ_SSHOTGUN, sys);
  PlayerNoise(ent, shot.start, PNOISE_WEAPON, sys);
  G_RemoveAmmo(ent, sys);
}

export function Weapon_SuperShotgun(ent: Entity, sys: EntitySystem): void {
  Weapon_Generic(ent, 6, 17, 57, 61, [29, 42, 57], [7], (e) => weapon_supershotgun_fire(e, sys), sys);
}

// ======================================================================
// RAILGUN

export function weapon_railgun_fire(ent: Entity, sys: EntitySystem): void {
  // normal damage too extreme for DM
  const classic = sys.ruleset === 'v321'; // 3.21: 150 / 250 outside deathmatch
  let damage = sys.deathmatch ? 100 : classic ? 150 : 125;
  let kick = sys.deathmatch ? 200 : classic ? 250 : 225;

  if (fireState.is_quad) {
    damage *= fireState.damage_multiplier;
    kick *= fireState.damage_multiplier;
  }

  const { start, dir } = projectSource(ent, ent.client!.v_angle ?? ent.angles, { x: 0, y: 7, z: -8 }, sys);
  fire_rail(ent, start, dir, damage, kick, sys);

  P_AddWeaponKick(ent, scaled(vForward(ent), -3), { x: -3, y: 0, z: 0 }, sys);

  muzzleflash(ent, MZ_RAILGUN, sys);
  PlayerNoise(ent, start, PNOISE_WEAPON, sys);
  G_RemoveAmmo(ent, sys);
}

export function Weapon_Railgun(ent: Entity, sys: EntitySystem): void {
  Weapon_Generic(ent, 3, 18, 56, 61, [56], [4], (e) => weapon_railgun_fire(e, sys), sys);
}

// ======================================================================
// ION RIPPER AND PHALANX (xatrix p_xatrix_weapon.cpp)

/** weapon_ionripper_fire: a boomerang (50 damage, 30 in deathmatch) a degree off to either side at random. */
export function weapon_ionripper_fire(ent: Entity, sys: EntitySystem): void {
  let damage = sys.deathmatch ? 30 : 50;
  if (fireState.is_quad) damage *= fireState.damage_multiplier;

  const v = ent.client!.v_angle ?? ent.angles;
  const tempang = { x: v.x, y: f(v.y + sys.rng.crandom()), z: v.z };
  const { start, dir } = projectSource(ent, tempang, { x: 16, y: 7, z: -8 }, sys);

  P_AddWeaponKick(ent, scaled(vForward(ent), -3), { x: -3, y: 0, z: 0 }, sys);
  fire_ionripper(ent, start, dir, damage, 500, EntityEffects.IonRipper, sys);

  muzzleflash(ent, MZ_IONRIPPER, sys);
  PlayerNoise(ent, start, PNOISE_WEAPON, sys);
  G_RemoveAmmo(ent, sys);
}

export function Weapon_Ionripper(ent: Entity, sys: EntitySystem): void {
  Weapon_Generic(ent, 5, 7, 36, 39, [36], [6], (e) => weapon_ionripper_fire(e, sys), sys);
}

/** weapon_phalanx_fire: two plasma balls a shot, one a degree to each side; the second (frame 8) has a weak radius and uses the ammo. */
export function weapon_phalanx_fire(ent: Entity, sys: EntitySystem): void {
  let damage = sys.rng.irandomRange(70, 80);
  let radius_damage = 120;
  const damage_radius = 120;
  if (fireState.is_quad) {
    damage *= fireState.damage_multiplier;
    radius_damage *= fireState.damage_multiplier;
  }

  const va = ent.client!.v_angle ?? ent.angles;
  if (ent.client!.gun_frame === 8) {
    const v = { x: va.x, y: f(va.y - 1.5), z: va.z };
    const { start, dir } = projectSource(ent, v, { x: 0, y: 8, z: -8 }, sys);
    radius_damage = 30;
    fire_plasma(ent, start, dir, damage, 725, damage_radius, radius_damage, sys);
    muzzleflash(ent, MZ_PHALANX2, sys);
    G_RemoveAmmo(ent, sys);
  } else {
    const v = { x: va.x, y: f(va.y + 1.5), z: va.z };
    const { start, dir } = projectSource(ent, v, { x: 0, y: 8, z: -8 }, sys);
    fire_plasma(ent, start, dir, damage, 725, damage_radius, radius_damage, sys);
    muzzleflash(ent, MZ_PHALANX, sys);
    PlayerNoise(ent, start, PNOISE_WEAPON, sys);
  }

  P_AddWeaponKick(ent, scaled(vForward(ent), -2), { x: -2, y: 0, z: 0 }, sys);
}

export function Weapon_Phalanx(ent: Entity, sys: EntitySystem): void {
  Weapon_Generic(ent, 5, 20, 58, 63, [29, 42, 55], [7, 8], (e) => weapon_phalanx_fire(e, sys), sys);
}

// ======================================================================
// ETF RIFLE (rogue p_rogue_weapon.cpp)

/** weapon_etf_rifle_fire: a flechette every other frame while attack is held, the two barrels' offsets alternating. */
export function weapon_etf_rifle_fire(ent: Entity, sys: EntitySystem): void {
  const client = ent.client!;
  let damage = 10;
  let kick = 3;

  if (!(client.buttons & BUTTON_ATTACK)) {
    client.gun_frame = 8;
    return;
  }

  client.gun_frame = client.gun_frame === 6 ? 7 : 6;

  // PGM - adjusted to use the quantity entry in the weapon structure.
  if (ammoCount(ent) < (weaponItem(ent)?.quantity ?? 0)) {
    client.gun_frame = 8;
    NoAmmoWeaponChange(ent, sys);
    return;
  }

  if (fireState.is_quad) {
    damage *= fireState.damage_multiplier;
    kick *= fireState.damage_multiplier;
  }

  const kickOrigin = { x: 0, y: 0, z: 0 };
  const kickAngles = { x: 0, y: 0, z: 0 };
  for (const axis of ['x', 'y', 'z'] as const) {
    kickOrigin[axis] = f(sys.rng.crandom() * f(0.85));
    kickAngles[axis] = f(sys.rng.crandom() * f(0.85));
  }
  P_AddWeaponKick(ent, kickOrigin, kickAngles, sys);

  // get start / end positions
  const offset = client.gun_frame === 6 ? { x: 15, y: 8, z: -8 } : { x: 15, y: 6, z: -8 };
  const v = client.v_angle ?? ent.angles;
  const { start, dir } = projectSource(ent, { x: f(v.x + kickAngles.x), y: f(v.y + kickAngles.y), z: f(v.z + kickAngles.z) }, offset, sys);
  fire_flechette(ent, start, dir, damage, 1150, kick, sys);
  Weapon_PowerupSound(ent, sys);

  muzzleflash(ent, client.gun_frame === 6 ? MZ_ETF_RIFLE : MZ_ETF_RIFLE_2, sys);
  PlayerNoise(ent, start, PNOISE_WEAPON, sys);
  G_RemoveAmmo(ent, sys);

  attackAnimation(ent, randomBack(sys));
}

// ======================================================================
// PROX LAUNCHER

export function weapon_prox_fire(ent: Entity, sys: EntitySystem): void {
  // Paril: kill sideways angle on grenades; limit upwards angle so you don't fire behind you
  const v = ent.client!.v_angle ?? ent.angles;
  const { start, dir } = projectSource(ent, { x: Math.max(-62.5, v.x), y: v.y, z: v.z }, { x: 8, y: 0, z: -8 }, sys);

  P_AddWeaponKick(ent, scaled(vForward(ent), -2), { x: -1, y: 0, z: 0 }, sys);

  fire_prox(ent, start, dir, fireState.damage_multiplier, 600, sys);

  muzzleflash(ent, MZ_PROX, sys);
  PlayerNoise(ent, start, PNOISE_WEAPON, sys);
  G_RemoveAmmo(ent, sys);
}

export function Weapon_ProxLauncher(ent: Entity, sys: EntitySystem): void {
  Weapon_Generic(ent, 5, 16, 59, 64, [34, 51, 59], [6], (e) => weapon_prox_fire(e, sys), sys);
}

// ======================================================================
// TESLA

/** weapon_tesla_fire: the mine, thrown faster the longer it was held. */
export function weapon_tesla_fire(ent: Entity, _held: boolean, sys: EntitySystem): void {
  const client = ent.client!;

  // Paril: kill sideways angle on grenades; limit upwards angle so you don't throw behind you
  const v = client.v_angle ?? ent.angles;
  const { start, dir } = projectSource(ent, { x: Math.max(-62.5, v.x), y: v.y, z: v.z }, { x: 0, y: 0, z: -22 }, sys);

  const timerMs = ms(client.grenade_time) - ms(sys.timeSeconds);
  const speed = Math.trunc(ent.health <= 0
    ? GRENADE_MINSPEED
    : Math.min(f(GRENADE_MINSPEED + f(f(f(GRENADE_TIMER_MS - timerMs) / 1000) * f((GRENADE_MAXSPEED - GRENADE_MINSPEED) / f(GRENADE_TIMER_MS / 1000)))),
      GRENADE_MAXSPEED));

  client.grenade_time = 0;

  fire_tesla(ent, start, dir, fireState.damage_multiplier, speed, sys);

  G_RemoveAmmo(ent, sys, 1);
}

export function Weapon_Tesla(ent: Entity, sys: EntitySystem): void {
  Throw_Generic(ent, 8, 32, -1, null, 1, 2, [21], false, null, weapon_tesla_fire, false, sys);
}

/** TRAP_TIMER, TRAP_MINSPEED, TRAP_MAXSPEED (p_xatrix_weapon.cpp). */
const TRAP_TIMER_MS = 5000;
const TRAP_MINSPEED = 300;
const TRAP_MAXSPEED = 700;

/** weapon_trap_fire: the trap, thrown faster the longer it was held. */
export function weapon_trap_fire(ent: Entity, _held: boolean, sys: EntitySystem): void {
  const client = ent.client!;

  // Paril: kill sideways angle on grenades; limit upwards angle so you don't throw behind you
  const v = client.v_angle ?? ent.angles;
  const { start, dir } = projectSource(ent, { x: Math.max(-62.5, v.x), y: v.y, z: v.z }, { x: 8, y: 0, z: -8 }, sys);

  const timerMs = ms(client.grenade_time) - ms(sys.timeSeconds);
  const speed = Math.trunc(ent.health <= 0
    ? TRAP_MINSPEED
    : Math.min(f(TRAP_MINSPEED + f(f(f(TRAP_TIMER_MS - timerMs) / 1000) * f((TRAP_MAXSPEED - TRAP_MINSPEED) / f(TRAP_TIMER_MS / 1000)))),
      TRAP_MAXSPEED));

  client.grenade_time = 0;

  fire_trap(ent, start, dir, speed, sys);

  G_RemoveAmmo(ent, sys, 1);
}

export function Weapon_Trap(ent: Entity, sys: EntitySystem): void {
  Throw_Generic(ent, 15, 48, 5, 'weapons/trapcock.wav', 11, 12, [29, 34, 39, 48], false, 'weapons/traploop.wav', weapon_trap_fire, false, sys);
}

export function Weapon_ETF_Rifle(ent: Entity, sys: EntitySystem): void {
  Weapon_Repeating(ent, 4, 7, 37, 41, [18, 28], (e) => weapon_etf_rifle_fire(e, sys), sys);
}

// ======================================================================
// PLASMA BEAM (rogue p_rogue_weapon.cpp)

/** Heatbeam_Fire: the beam fires every frame while attack is held and there is ammo; frames 8-11 loop. */
export function Heatbeam_Fire(ent: Entity, sys: EntitySystem): void {
  const client = ent.client!;
  const firing = !!(client.buttons & BUTTON_ATTACK);
  const item = weaponItem(ent);
  const hasAmmo = ammoCount(ent) >= (item?.quantity ?? 0);

  if (!firing || !hasAmmo) {
    client.gun_frame = 13;
    client.weapon_sound = 0;
    client.gunskin = 0;
    if (firing && !hasAmmo) NoAmmoWeaponChange(ent, sys);
    return;
  }

  // start on frame 8
  if (client.gun_frame > 12) client.gun_frame = 8;
  else client.gun_frame++;
  if (client.gun_frame === 12) client.gun_frame = 8;

  // play weapon sound for firing
  client.weapon_sound = sys.soundIndex('weapons/bfg__l1a.wav');
  client.gunskin = 1;

  let damage = 15;
  let kick = sys.deathmatch ? 75 : 30; // really knock 'em around in deathmatch
  if (fireState.is_quad) {
    damage *= fireState.damage_multiplier;
    kick *= fireState.damage_multiplier;
  }

  if (client.kick) client.kick.time = 0;

  const { start, dir } = projectSource(ent, client.v_angle ?? ent.angles, { x: 7, y: 2, z: -3 }, sys);
  fire_heatbeam(ent, start, dir, damage, kick, sys);
  Weapon_PowerupSound(ent, sys);

  muzzleflash(ent, MZ_HEATBEAM, sys);
  PlayerNoise(ent, start, PNOISE_WEAPON, sys);
  G_RemoveAmmo(ent, sys);

  attackAnimation(ent, randomBack(sys));
}

export function Weapon_Heatbeam(ent: Entity, sys: EntitySystem): void {
  Weapon_Repeating(ent, 8, 12, 42, 47, [35], (e) => Heatbeam_Fire(e, sys), sys);
}

// ======================================================================
// DISRUPTOR (rogue p_rogue_weapon.cpp)

export function weapon_tracker_fire(self: Entity, sys: EntitySystem): void {
  // PMM - felt a little high at 25
  let damage = sys.deathmatch ? 45 : 135;
  if (fireState.is_quad) damage *= fireState.damage_multiplier; // pgm

  const mins = { x: -16, y: -16, z: -16 };
  const maxs = { x: 16, y: 16, z: 16 };
  const { start, dir } = projectSource(self, self.client!.v_angle ?? self.angles, { x: 24, y: 8, z: -8 }, sys);
  const end = { x: f(start.x + f(dir.x * 8192)), y: f(start.y + f(dir.y * 8192)), z: f(start.z + f(dir.z * 8192)) };
  let enemy: Entity | null = null;
  // PMM - doing two traces .. one point and one box
  let mask = MASK_PROJECTILE;
  // [Paril-KEX] players do not shoot each other in co-op (G_ShouldPlayersCollide)
  if (sys.coop) mask &= ~CONTENTS_PLAYER;
  const target = (tr: { ent?: Entity | null }) => {
    const e = tr.ent;
    if (e && (e.svflags & ServerFlags.Monster || e.client || e.flags & EntityFlags.Damageable) && e.health > 0) enemy = e;
  };
  let tr = sys.trace(start, null, null, end, self, mask);
  if (tr.ent && tr.ent !== sys.world) target(tr);
  else {
    tr = sys.trace(start, mins, maxs, end, self, mask);
    if (tr.ent && tr.ent !== sys.world) target(tr);
  }

  P_AddWeaponKick(self, scaled(vForward(self), -2), { x: -1, y: 0, z: 0 }, sys);
  fire_tracker(self, start, dir, damage, 1000, enemy, sys);
  muzzleflash(self, MZ_TRACKER, sys);
  PlayerNoise(self, start, PNOISE_WEAPON, sys);
  G_RemoveAmmo(self, sys);
}

export function Weapon_Disintegrator(ent: Entity, sys: EntitySystem): void {
  Weapon_Generic(ent, 4, 9, 29, 34, [14, 19, 23], [5], (e) => weapon_tracker_fire(e, sys), sys);
}

// ======================================================================
// BFG10K

/** DAMAGE_TIME: 500 ms, plus the slack a 10 Hz server would have (100 ms less the frame). */
const damageTime = (sys: EntitySystem) => Math.round((0.5 + (0.1 - sys.frameTimeSeconds)) * 1000) / 1000;

export function weapon_bfg_fire(ent: Entity, sys: EntitySystem): void {
  const client = ent.client!;
  let damage = sys.deathmatch ? 200 : 500;
  const damage_radius = 1000;

  if (client.gun_frame === 9) {
    // send muzzle flash
    muzzleflash(ent, MZ_BFG, sys);
    PlayerNoise(ent, ent.origin, PNOISE_WEAPON, sys);
    return;
  }

  // cells can go down during windup (from power armor hits), so check again and abort firing if we don't have enough now
  if (ammoCount(ent) < 50) return;

  if (fireState.is_quad) damage *= fireState.damage_multiplier;

  const { start, dir } = projectSource(ent, client.v_angle ?? ent.angles, { x: 8, y: 8, z: -8 }, sys);
  fire_bfg(ent, start, dir, damage, 400, damage_radius, sys);

  P_AddWeaponKick(ent, scaled(vForward(ent), -2), { x: -20, y: 0, z: f(sys.rng.crandom() * 8) }, sys);
  client.kick!.total = damageTime(sys);
  client.kick!.time = at(sys.timeSeconds, client.kick!.total);

  muzzleflash(ent, MZ_BFG2, sys);
  PlayerNoise(ent, start, PNOISE_WEAPON, sys);
  G_RemoveAmmo(ent, sys);
}

export function Weapon_BFG(ent: Entity, sys: EntitySystem): void {
  Weapon_Generic(ent, 8, 32, sys.ruleset === 'v321' ? 55 : 54, 58, [39, 45, 50, 55], [9, 17], (e) => weapon_bfg_fire(e, sys), sys);
}


// ======================================================================
// 3.21 (p_weapon.c): the weapons whose fire functions step the gun frame themselves

/** 3.21 NoAmmo: the click, at most once a second, then the weapon change. */
function noAmmo321(ent: Entity, sys: EntitySystem): void {
  if (sys.timeSeconds >= (ent.pain_debounce_time ?? 0)) {
    sys.sound(ent, 2, 'weapons/noammo.wav', 1, ATTN_NORM, 0); // CHAN_VOICE
    ent.pain_debounce_time = sys.timeSeconds + 1;
  }
  NoAmmoWeaponChange(ent, sys);
}

/** Weapon_HyperBlaster_Fire (3.21): damage 15 in deathmatch, 20 otherwise. */
function HyperBlaster_Fire321(ent: Entity, sys: EntitySystem): void {
  const client = ent.client!;
  client.weapon_sound = sys.soundIndex('weapons/hyprbl1a.wav');
  if (!(client.buttons & BUTTON_ATTACK)) {
    client.gun_frame++;
  } else {
    if (!ammoCount(ent)) {
      noAmmo321(ent, sys);
    } else {
      const rotation = (client.gun_frame - 5) * 2 * Math.PI / 6;
      const offset = { x: f(-4 * Math.sin(rotation)), y: 0, z: f(4 * Math.cos(rotation)) };
      const effect = client.gun_frame === 6 || client.gun_frame === 9 ? EntityEffects.HyperBlaster : 0;
      Blaster_Fire(ent, offset, sys.deathmatch ? 15 : 20, true, effect, sys);
      G_RemoveAmmo(ent, sys);
      attackAnimation(ent, 1);
    }
    client.gun_frame++;
    if (client.gun_frame === 12 && ammoCount(ent)) client.gun_frame = 6;
  }
  if (client.gun_frame === 12) {
    sys.sound(ent, CHAN_AUTO, 'weapons/hyprbd1a.wav', 1, ATTN_NORM, 0);
    client.weapon_sound = 0;
  }
}

/** Machinegun_Fire (3.21): it steps ps.gunframe itself and does not start the muzzle at frame 4. */
function Machinegun_Fire321(ent: Entity, sys: EntitySystem): void {
  const client = ent.client!;
  let damage = 8;
  let kick = 2;
  if (!(client.buttons & BUTTON_ATTACK)) {
    client.machinegun_shots = 0;
    client.gun_frame++;
    return;
  }
  client.gun_frame = client.gun_frame === 5 ? 4 : 5;
  if (ammoCount(ent) < 1) {
    client.gun_frame = 6;
    noAmmo321(ent, sys);
    return;
  }
  if (fireState.is_quad) {
    damage *= fireState.damage_multiplier;
    kick *= fireState.damage_multiplier;
  }
  // 3.21 draws the y and z kicks first (origin, then angle, for each), then the x origin kick
  const kickOrigin = { x: 0, y: 0, z: 0 };
  const kickAngles = { x: f((client.machinegun_shots ?? 0) * -1.5), y: 0, z: 0 };
  for (const axis of ['y', 'z'] as const) {
    kickOrigin[axis] = f(sys.rng.crandom() * 0.35);
    kickAngles[axis] = f(sys.rng.crandom() * 0.7);
  }
  kickOrigin.x = f(sys.rng.crandom() * 0.35);
  // raise the gun as it is firing
  if (!sys.deathmatch) client.machinegun_shots = Math.min((client.machinegun_shots ?? 0) + 1, 9);
  P_AddWeaponKick(ent, kickOrigin, kickAngles, sys);
  const v = client.v_angle ?? ent.angles;
  const angles = { x: f(v.x + kickAngles.x), y: f(v.y + kickAngles.y), z: f(v.z + kickAngles.z) };
  const { start, dir } = projectSource(ent, angles, { x: 0, y: 8, z: -8 }, sys);
  fire_bullet(ent, start, dir, damage, kick, DEFAULT_BULLET_HSPREAD, DEFAULT_BULLET_VSPREAD, DamageMod.MACHINEGUN, sys);
  muzzleflash(ent, MZ_MACHINEGUN, sys);
  PlayerNoise(ent, start, PNOISE_WEAPON, sys);
  G_RemoveAmmo(ent, sys);
  attackAnimation(ent, randomBack(sys));
}

/** Chaingun_Fire (3.21) */
function Chaingun_Fire321(ent: Entity, sys: EntitySystem): void {
  const client = ent.client!;
  let damage = sys.deathmatch ? 6 : 8;
  let kick = 2;
  if (client.gun_frame === 5) sys.sound(ent, CHAN_AUTO, 'weapons/chngnu1a.wav', 1, ATTN_IDLE, 0);
  if (client.gun_frame === 14 && !(client.buttons & BUTTON_ATTACK)) {
    client.gun_frame = 32;
    client.weapon_sound = 0;
    return;
  } else if (client.gun_frame === 21 && client.buttons & BUTTON_ATTACK && ammoCount(ent)) {
    client.gun_frame = 15;
  } else {
    client.gun_frame++;
  }
  if (client.gun_frame === 22) {
    client.weapon_sound = 0;
    sys.sound(ent, CHAN_AUTO, 'weapons/chngnd1a.wav', 1, ATTN_IDLE, 0);
  } else {
    client.weapon_sound = sys.soundIndex('weapons/chngnl1a.wav');
  }
  attackAnimation(ent, client.gun_frame & 1);
  let shots: number;
  if (client.gun_frame <= 9) shots = 1;
  else if (client.gun_frame <= 14) shots = client.buttons & BUTTON_ATTACK ? 2 : 1;
  else shots = 3;
  shots = Math.min(shots, ammoCount(ent));
  if (!shots) {
    noAmmo321(ent, sys);
    return;
  }
  if (fireState.is_quad) {
    damage *= fireState.damage_multiplier;
    kick *= fireState.damage_multiplier;
  }
  const kickOrigin = { x: 0, y: 0, z: 0 };
  const kickAngles = { x: 0, y: 0, z: 0 };
  for (const axis of ['x', 'y', 'z'] as const) {
    kickOrigin[axis] = f(sys.rng.crandom() * f(0.35));
    kickAngles[axis] = f(sys.rng.crandom() * f(0.7));
  }
  P_AddWeaponKick(ent, kickOrigin, kickAngles, sys);
  const angles = client.v_angle ?? ent.angles;
  let start: Vec3 = ent.origin;
  for (let i = 0; i < shots; i++) {
    // r = 7 + crandom()*4; u = crandom()*4 (id draws r first)
    const r = f(7 + f(sys.rng.crandom() * 4));
    const u = f(sys.rng.crandom() * 4);
    const shot = projectSource(ent, angles, { x: 0, y: r, z: f(u - 8) }, sys);
    start = shot.start;
    fire_bullet(ent, shot.start, shot.dir, damage, kick, DEFAULT_BULLET_HSPREAD, DEFAULT_BULLET_VSPREAD, DamageMod.CHAINGUN, sys);
  }
  muzzleflash(ent, MZ_CHAINGUN1 + shots - 1, sys);
  PlayerNoise(ent, start, PNOISE_WEAPON, sys);
  G_RemoveAmmo(ent, sys, shots);
}

/** Weapon_Grenade (3.21): a hand grenade's own state machine (no Throw_Generic, no think times). */
function Weapon_Grenade321(ent: Entity, sys: EntitySystem): void {
  const client = ent.client!;
  const now = sys.timeSeconds;
  if (client.newWeapon && client.weaponstate === WeaponStateEnum.WEAPON_READY) {
    ChangeWeapon(ent, undefined, sys);
    return;
  }
  if (client.weaponstate === WeaponStateEnum.WEAPON_ACTIVATING) {
    client.weaponstate = WeaponStateEnum.WEAPON_READY;
    client.gun_frame = 16;
    return;
  }
  if (client.weaponstate === WeaponStateEnum.WEAPON_READY) {
    if (((client.latched_buttons ?? 0) | client.buttons) & BUTTON_ATTACK) {
      client.latched_buttons = (client.latched_buttons ?? 0) & ~BUTTON_ATTACK;
      if (ammoCount(ent)) {
        client.gun_frame = 1;
        client.weaponstate = WeaponStateEnum.WEAPON_FIRING;
        client.grenade_time = 0;
      } else {
        noAmmo321(ent, sys);
      }
      return;
    }
    if (client.gun_frame === 29 || client.gun_frame === 34 || client.gun_frame === 39 || client.gun_frame === 48) {
      if (sys.rng.irandom(16)) return;
    }
    if (++client.gun_frame > 48) client.gun_frame = 16;
    return;
  }
  if (client.weaponstate === WeaponStateEnum.WEAPON_FIRING) {
    if (client.gun_frame === 5) sys.sound(ent, CHAN_WEAPON, 'weapons/hgrena1b.wav', 1, ATTN_NORM, 0);
    if (client.gun_frame === 11) {
      if (!client.grenade_time) {
        // 3.21 keeps grenade_time and level.time as floats: float(25.6) + 3.2 rounds up, leaving a 399 throw, not 400
        client.grenade_time = f(f(now) + 3.0 + 0.2);
        client.weapon_sound = sys.soundIndex('weapons/hgrenc1b.wav');
      }
      // they waited too long, detonate it in their hand
      if (!client.grenade_blew_up && f(now) >= client.grenade_time) {
        client.weapon_sound = 0;
        weapon_grenade_fire321(ent, true, sys);
        client.grenade_blew_up = true;
      }
      if (client.buttons & BUTTON_ATTACK) return;
      if (client.grenade_blew_up) {
        if (f(now) >= (client.grenade_time ?? 0)) {
          client.gun_frame = 15;
          client.grenade_blew_up = false;
        } else {
          return;
        }
      }
    }
    if (client.gun_frame === 12) {
      client.weapon_sound = 0;
      weapon_grenade_fire321(ent, false, sys);
    }
    if (client.gun_frame === 15 && f(now) < (client.grenade_time ?? 0)) return;
    client.gun_frame++;
    if (client.gun_frame === 16) {
      client.grenade_time = 0;
      client.weaponstate = WeaponStateEnum.WEAPON_READY;
    }
  }
}

/** weapon_grenade_fire (3.21): thrown from the viewheight, speed by how long it was held. */
function weapon_grenade_fire321(ent: Entity, held: boolean, sys: EntitySystem): void {
  const client = ent.client!;
  let damage = 125;
  const radius = f(damage + 40);
  if (fireState.is_quad) damage *= fireState.damage_multiplier;
  const v = client.v_angle ?? ent.angles;
  const { start, dir } = projectSource(ent, v, { x: 8, y: 8, z: -8 }, sys);
  // both times are floats in 3.21 (6.1f - 5.2f is 0.90000009, not 0.9)
  const timer = f(f(client.grenade_time ?? 0) - f(sys.timeSeconds));
  // C does this in double (GRENADE_TIMER is 3.0) and truncates to int: a 0.9 s timer gives 679, not 680
  const speed = Math.trunc(400 + (3.0 - timer) * (400 / 3.0));
  fire_grenade2(ent, start, dir, damage, speed, timer, radius, held, sys);
  G_RemoveAmmo(ent, sys, 1);
  client.grenade_time = f(f(sys.timeSeconds) + 1.0);
  if (ent.deadflag || ent.modelindex !== MODELINDEX_PLAYER || ent.health <= 0) return;
  if (client.pm_flags & PmFlag.Ducked) {
    client.anim_priority = ANIM_ATTACK;
    ent.frame = FRAME_crattak1 - 1;
    client.anim_end = FRAME_crattak3;
  } else {
    client.anim_priority = ANIM_ATTACK | ANIM_REVERSED;
    ent.frame = FRAME_wave08;
    client.anim_end = FRAME_wave01;
  }
}

// ======================================================================
// CHAINFIST

const CHAINFIST_REACH = 24;
const MELEE_MAX_HIT = 4;

/** boxes_intersect */
const boxesIntersect = (amin: Vec3, amax: Vec3, bmin: Vec3, bmax: Vec3) =>
  amin.x <= bmax.x && amax.x >= bmin.x && amin.y <= bmax.y && amax.y >= bmin.y && amin.z <= bmax.z && amax.z >= bmin.z;

const closestPointToBox = (p: Vec3, mins: Vec3, maxs: Vec3): Vec3 => ({
  x: Math.min(Math.max(p.x, mins.x), maxs.x), y: Math.min(Math.max(p.y, mins.y), maxs.y), z: Math.min(Math.max(p.z, mins.z), maxs.z),
});
const boxOf = (e: Entity): [Vec3, Vec3] => [fadd(e.origin, e.mins), fadd(e.origin, e.maxs)];

/** fire_player_melee_BoxFilter: something hurtable within reach and, unless the boxes overlap, in front. */
function meleeTarget(check: Entity, self: Entity, start: Vec3, aim: Vec3, reach: number): boolean {
  if (!check.inUse || !check.takedamage || check === self) return false;
  const toCheck = closestPointToBox(start, ...boxOf(check));
  const toSelf = closestPointToBox(toCheck, ...boxOf(self));
  const len = flength(fsub(toCheck, toSelf));
  if (len > reach) return false;
  // check angle if we aren't intersecting
  const shrink = { x: 2, y: 2, z: 2 };
  if (!boxesIntersect(fadd(check.absmin, shrink), fsub(check.absmax, shrink), fadd(self.absmin, shrink), fsub(self.absmax, shrink))) {
    const dir = fnormalized(fsub(fscale(fadd(check.absmin, check.absmax), 0.5), start));
    if (fdot(dir, aim) < f(0.7)) return false;
  }
  return true;
}

/** fire_player_melee: hit up to four things within reach. */
function fire_player_melee(self: Entity, start: Vec3, aim: Vec3, reach: number, damage: number, kick: number, mod: DamageMod, sys: EntitySystem): boolean {
  const vec = { x: reach - 1, y: reach - 1, z: reach - 1 };
  const targets = sys.findInBox(fsub(self.absmin, vec), fadd(self.absmax, vec))
    .filter((e) => e.solid !== Solid.Trigger && e.solid !== Solid.Not && meleeTarget(e, self, start, aim, reach))
    .slice(0, MELEE_MAX_HIT);

  let wasHit = false;
  for (const hit of targets) {
    if (!hit.inUse || !hit.takedamage) continue;
    if (!CanDamage(self, hit, sys)) continue;
    const point = closestPointToBox(start, ...boxOf(hit));
    if (hit.svflags & ServerFlags.Monster) hit.pain_debounce_time -= randomTime(sys, 5, 75);
    const flags = mod === DamageMod.CHAINFIST ? DamageFlags.DESTROY_ARMOR | DamageFlags.NO_KNOCKBACK : DamageFlags.NO_KNOCKBACK;
    T_Damage(hit as any, self as any, self as any, aim, point, fscale(aim, -1), damage, Math.trunc(kick / 2), flags, mod, sys.timeSeconds,
      sys.multicast.bind(sys), undefined, sys);
    wasHit = true;
  }
  return wasHit;
}

/** weapon_chainfist_fire: saw at what is in front; let go and the blade winds down. */
export function weapon_chainfist_fire(ent: Entity, sys: EntitySystem): void {
  const client = ent.client!;
  if (!(client.buttons & BUTTON_ATTACK)) {
    if (client.gun_frame === 13 || client.gun_frame === 23 || client.gun_frame >= 32) {
      client.gun_frame = 33;
      return;
    }
  }

  let damage = sys.deathmatch ? 15 : 7;
  if (fireState.is_quad) damage *= fireState.damage_multiplier;

  const { start, dir } = projectSource(ent, client.v_angle ?? ent.angles, { x: 0, y: 0, z: -4 }, sys);

  if (fire_player_melee(ent, start, dir, CHAINFIST_REACH, damage, 100, DamageMod.CHAINFIST, sys)) {
    if (ms(client.empty_click_sound) < ms(sys.timeSeconds)) {
      client.empty_click_sound = at(sys.timeSeconds, 0.5);
      sys.sound(ent, CHAN_WEAPON, 'weapons/sawslice.wav', 1, ATTN_NORM, 0);
    }
  }

  PlayerNoise(ent, start, PNOISE_WEAPON, sys);

  client.gun_frame++;

  if (client.buttons & BUTTON_ATTACK) {
    if (client.gun_frame === 12) client.gun_frame = 14;
    else if (client.gun_frame === 22) client.gun_frame = 24;
    else if (client.gun_frame >= 32) client.gun_frame = 7;
  }

  // start the animation
  if (client.anim_priority !== ANIM_ATTACK || sys.rng.frandom() < 0.25) attackAnimation(ent, 1);
}

/** chainfist_smoke: the motor's two-stroke smoke, seen by its owner. */
function chainfist_smoke(ent: Entity, sys: EntitySystem): void {
  const { start } = projectSource(ent, ent.client!.v_angle ?? ent.angles, { x: 8, y: 8, z: -4 }, sys);
  sys.unicast(ent, false, ServerCommand.temp_entity, TempEntity.CHAINFIST_SMOKE, start);
}

export function Weapon_ChainFist(ent: Entity, sys: EntitySystem): void {
  const client = ent.client!;
  Weapon_Repeating(ent, 4, 32, 57, 60, null, (e) => weapon_chainfist_fire(e, sys), sys);

  // smoke on idle sequence
  if ((client.gun_frame === 42 || client.gun_frame === 51) && sys.rng.irandom(8)) {
    if ((client.pers as { hand?: number } | undefined)?.hand !== CENTER_HANDED && sys.rng.frandom() < 0.4) chainfist_smoke(ent, sys);
  }

  // set the appropriate weapon sound
  if (client.weaponstate === WeaponStateEnum.WEAPON_FIRING) client.weapon_sound = sys.soundIndex('weapons/sawhit.wav');
  else if (client.weaponstate === WeaponStateEnum.WEAPON_DROPPING) client.weapon_sound = 0;
  else if (itemOfWeapon(client.inventory.currentWeapon) === ItemId.IT_WEAPON_CHAINFIST) client.weapon_sound = sys.soundIndex('weapons/sawidle.wav');
}

saveables('combat/weapons/p_weapon', { weapon_grenade_fire, Weapon_Grenade, weapon_grenadelauncher_fire, Weapon_GrenadeLauncher, Weapon_RocketLauncher_Fire, Weapon_RocketLauncher, Weapon_Blaster_Fire, Weapon_Blaster, Weapon_HyperBlaster_Fire, Weapon_HyperBlaster, Machinegun_Fire, Weapon_Machinegun, Chaingun_Fire, Weapon_Chaingun, weapon_shotgun_fire, Weapon_Shotgun, weapon_supershotgun_fire, Weapon_SuperShotgun, weapon_railgun_fire, Weapon_Railgun, Weapon_Ionripper, Weapon_Phalanx, Weapon_ProxLauncher, weapon_tesla_fire, Weapon_Tesla, weapon_trap_fire, Weapon_Trap, Weapon_ETF_Rifle, Weapon_Heatbeam, Weapon_Disintegrator, weapon_bfg_fire, Weapon_BFG, Weapon_ChainFist });

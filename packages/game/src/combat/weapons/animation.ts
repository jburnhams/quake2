// =================================================================
// Quake II - Weapon Animation System
// =================================================================

import { PlayerButton } from '@quake2ts/shared';
import { Entity } from '../../entities/entity.js';
import { EntitySystem } from '../../entities/system.js';
import { WeaponStateEnum } from './state.js';
import { ChangeWeapon, NoAmmoWeaponChange } from './switching.js';
import { Weapon_AnimationTime } from './common.js';
import { ITEMLIST } from '../../items/itemlist.js';
import { itemCount, itemOfWeapon } from '../../player/hud.js';
import { PmFlag, SoundChannel, ATTN_NORM } from '@quake2ts/shared';
import { MODELINDEX_PLAYER } from '../../player/view.js';
import {
    ANIM_ATTACK, ANIM_REVERSED, FRAME_attack1, FRAME_attack8, FRAME_crattak1, FRAME_crattak9,
    FRAME_crpain1, FRAME_crpain4, FRAME_pain301, FRAME_pain304,
} from '../../entities/player_anim.js';

const BUTTON_ATTACK = PlayerButton.Attack;
const BUTTON_HOLSTER = PlayerButton.Holster;

/** Times are seconds on a 25 ms clock; compare them in whole milliseconds, as gtime_t does. */
const ms = (t: number | null | undefined) => Math.round((t ?? 0) * 1000);
const reached = (t: number | null | undefined, now: number) => ms(t) <= ms(now);

/** Whether the weapon has the ammo for a shot (Weapon_HandleReady: none needed, or its item's quantity). */
function hasAmmoForShot(ent: Entity): boolean {
    const item = ITEMLIST[itemOfWeapon(ent.client!.inventory.currentWeapon)];
    return !item?.ammo || itemCount(ent, item.ammo) >= item.quantity;
}

/** Weapon_CanAnimate: VWep animations screw up corpses (and anything not drawn as the player). */
const canAnimate = (ent: Entity) => !ent.deadflag && ent.modelindex === MODELINDEX_PLAYER;

/** The body's put-away animation: pain3 (or crouched pain) run backwards (ANIM_ATTACK | ANIM_REVERSED). */
function putAwayAnimation(ent: Entity) {
    const client = ent.client!;
    client.anim_priority = ANIM_ATTACK | ANIM_REVERSED;
    if (client.pm_flags & PmFlag.Ducked) {
        ent.frame = FRAME_crpain4 + 1;
        client.anim_end = FRAME_crpain1;
    } else {
        ent.frame = FRAME_pain304 + 1;
        client.anim_end = FRAME_pain301;
    }
    client.anim_time = 0;
}

/** Weapon_Generic's attack animation, started as the weapon begins firing. */
function attackAnimation(ent: Entity) {
    const client = ent.client!;
    client.anim_priority = ANIM_ATTACK;
    if (client.pm_flags & PmFlag.Ducked) {
        ent.frame = FRAME_crattak1 - 1;
        client.anim_end = FRAME_crattak9;
    } else {
        ent.frame = FRAME_attack1 - 1;
        client.anim_end = FRAME_attack8;
    }
    client.anim_time = 0;
}

/** COOP_DAMAGE_FIRING_TIME: how long after firing a coop player counts as firing. */
const COOP_DAMAGE_FIRING_TIME = 2.5;

/** Weapon_PowerupSound: the quad or double damage hum on a shot (CTF's strength and haste sounds are not ported). */
export function Weapon_PowerupSound(ent: Entity, sys: EntitySystem): void {
    const client = ent.client! as NonNullable<Entity['client']> & { quad_time?: number; double_time?: number; ctf_techsndtime?: number };
    const now = ms(sys.timeSeconds);
    const quad = ms(client.quad_time) > now;
    const double = ms(client.double_time) > now;
    if (quad && double) sys.sound(ent, SoundChannel.Item, 'ctf/tech2x.wav', 1, ATTN_NORM, 0);
    else if (quad) sys.sound(ent, SoundChannel.Item, 'items/damage3.wav', 1, ATTN_NORM, 0);
    else if (double) sys.sound(ent, SoundChannel.Item, 'misc/ddamage3.wav', 1, ATTN_NORM, 0);
    else if (ms(client.quadfire_time) > now && ms(client.ctf_techsndtime) < now) {
        client.ctf_techsndtime = Math.round((sys.timeSeconds + 1) * 1000) / 1000;
        sys.sound(ent, SoundChannel.Item, 'ctf/tech3.wav', 1, ATTN_NORM, 0);
    }
}

/** Weapon_SetFinished: the time until the weapon may fire again. */
export function Weapon_SetFinished(ent: Entity, now: number) {
    ent.client!.weapon_fire_finished = now + Weapon_AnimationTime(ent);
}

/** Weapon_HandleDropping */
function handleDropping(ent: Entity, FRAME_DEACTIVATE_LAST: number, now: number, sys: EntitySystem): boolean {
    const client = ent.client!;
    if (client.weaponstate !== WeaponStateEnum.WEAPON_DROPPING) return false;
    if (reached(client.weapon_think_time, now)) {
        if (client.gun_frame === FRAME_DEACTIVATE_LAST) {
            ChangeWeapon(ent, undefined, sys);
            return true;
        } else if (FRAME_DEACTIVATE_LAST - client.gun_frame === 4) {
            putAwayAnimation(ent);
        }
        client.gun_frame++;
        client.weapon_think_time = now + Weapon_AnimationTime(ent);
    }
    return true;
}

/** Weapon_HandleActivating */
function handleActivating(ent: Entity, FRAME_ACTIVATE_LAST: number, FRAME_IDLE_FIRST: number, now: number): boolean {
    const client = ent.client!;
    if (client.weaponstate !== WeaponStateEnum.WEAPON_ACTIVATING) return false;
    if (!reached(client.weapon_think_time, now)) return false;
    client.weapon_think_time = now + Weapon_AnimationTime(ent);
    if (client.gun_frame === FRAME_ACTIVATE_LAST) {
        client.weaponstate = WeaponStateEnum.WEAPON_READY;
        client.gun_frame = FRAME_IDLE_FIRST;
        client.weapon_fire_buffered = false;
        Weapon_SetFinished(ent, now);
        return true;
    }
    client.gun_frame++;
    return true;
}

/** Weapon_HandleNewWeapon */
function handleNewWeapon(ent: Entity, FRAME_DEACTIVATE_FIRST: number, FRAME_DEACTIVATE_LAST: number, now: number): boolean {
    const client = ent.client!;
    const holstering = !!(((client.latched_buttons ?? 0) | client.buttons) & BUTTON_HOLSTER);
    if (!(client.newWeapon || holstering) || client.weaponstate === WeaponStateEnum.WEAPON_FIRING) return false;
    if (reached(client.weapon_think_time, now)) {
        if (!client.newWeapon) client.newWeapon = client.inventory.currentWeapon ?? undefined;
        client.weaponstate = WeaponStateEnum.WEAPON_DROPPING;
        client.gun_frame = FRAME_DEACTIVATE_FIRST;
        if (FRAME_DEACTIVATE_LAST - FRAME_DEACTIVATE_FIRST < 4) putAwayAnimation(ent);
        client.weapon_think_time = now + Weapon_AnimationTime(ent);
    }
    return true;
}

const READY_NONE = 0;
const READY_CHANGING = 1;
const READY_FIRING = 2;

/** Weapon_HandleReady */
function handleReady(ent: Entity, sys: EntitySystem, FRAME_IDLE_FIRST: number, FRAME_IDLE_LAST: number, pause_frames: number[] | null, now: number): number {
    const client = ent.client!;
    if (client.weaponstate !== WeaponStateEnum.WEAPON_READY) return READY_NONE;
    const requestFiring = client.weapon_fire_buffered || !!(((client.latched_buttons ?? 0) | client.buttons) & BUTTON_ATTACK);

    if (requestFiring && reached(client.weapon_fire_finished, now)) {
        client.latched_buttons = (client.latched_buttons ?? 0) & ~BUTTON_ATTACK;
        client.weapon_think_time = now;
        if (hasAmmoForShot(ent)) {
            client.weaponstate = WeaponStateEnum.WEAPON_FIRING;
            client.last_firing_time = now + COOP_DAMAGE_FIRING_TIME;
            return READY_FIRING;
        }
        NoAmmoWeaponChange(ent, sys);
        return READY_CHANGING;
    }
    if (reached(client.weapon_think_time, now)) {
        client.weapon_think_time = now + Weapon_AnimationTime(ent);
        if (client.gun_frame === FRAME_IDLE_LAST) {
            client.gun_frame = FRAME_IDLE_FIRST;
            return READY_CHANGING;
        }
        if (pause_frames) {
            for (const frame of pause_frames) {
                // irandom(16): non-zero fifteen times in sixteen.
                if (client.gun_frame === frame && sys.rng.irandom(16)) return READY_CHANGING;
            }
        }
        client.gun_frame++;
        return READY_CHANGING;
    }
    return READY_NONE;
}

/** Weapon_HandleFiring */
function handleFiring(ent: Entity, FRAME_IDLE_FIRST: number, fire: () => void, now: number) {
    const client = ent.client!;
    Weapon_SetFinished(ent, now);
    if (client.weapon_fire_buffered) {
        client.buttons |= BUTTON_ATTACK;
        client.weapon_fire_buffered = false;
    }
    fire();
    if (client.gun_frame === FRAME_IDLE_FIRST) {
        client.weaponstate = WeaponStateEnum.WEAPON_READY;
        client.weapon_fire_buffered = false;
    }
    client.weapon_think_time = now + Weapon_AnimationTime(ent);
}

/**
 * Weapon_Generic (rerelease p_weapon.cpp): the state machine every view weapon runs through,
 * dropping, raising, switching, idling and firing on its fire frames. Called each server frame
 * (Think_Weapon), and stepped by weapon_think_time at the weapon's 10 Hz.
 */
export function Weapon_Generic(
    ent: Entity,
    FRAME_ACTIVATE_LAST: number,
    FRAME_FIRE_LAST: number,
    FRAME_IDLE_LAST: number,
    FRAME_DEACTIVATE_LAST: number,
    pause_frames: number[] | null,
    fire_frames: number[] | null,
    fire: (ent: Entity) => void,
    sys: EntitySystem
) {
    if (!ent.client) return;
    if (sys.ruleset === 'v321') return Weapon_Generic321(ent, FRAME_ACTIVATE_LAST, FRAME_FIRE_LAST, FRAME_IDLE_LAST, FRAME_DEACTIVATE_LAST, pause_frames, fire_frames, fire, sys);
    const client = ent.client;
    const now = sys.timeSeconds;
    const FRAME_FIRE_FIRST = FRAME_ACTIVATE_LAST + 1;
    const FRAME_IDLE_FIRST = FRAME_FIRE_LAST + 1;
    const FRAME_DEACTIVATE_FIRST = FRAME_IDLE_LAST + 1;
    const fireOnFireFrame = () => {
        if (fire_frames?.includes(client.gun_frame)) {
            Weapon_PowerupSound(ent, sys);
            fire(ent);
        }
    };

    if (!canAnimate(ent)) return;
    if (handleDropping(ent, FRAME_DEACTIVATE_LAST, now, sys)) return;
    if (handleActivating(ent, FRAME_ACTIVATE_LAST, FRAME_IDLE_FIRST, now)) return;
    if (handleNewWeapon(ent, FRAME_DEACTIVATE_FIRST, FRAME_DEACTIVATE_LAST, now)) return;
    const state = handleReady(ent, sys, FRAME_IDLE_FIRST, FRAME_IDLE_LAST, pause_frames, now);
    if (state !== READY_NONE) {
        if (state === READY_FIRING) {
            client.gun_frame = FRAME_FIRE_FIRST;
            client.weapon_fire_buffered = false;
            if (client.weapon_thunk) client.weapon_think_time = (client.weapon_think_time ?? now) + sys.frameTimeSeconds;
            client.weapon_think_time = (client.weapon_think_time ?? now) + Weapon_AnimationTime(ent);
            Weapon_SetFinished(ent, now);
            fireOnFireFrame();
            // start the animation
            attackAnimation(ent);
        }
        return;
    }

    if (client.weaponstate === WeaponStateEnum.WEAPON_FIRING && reached(client.weapon_think_time, now)) {
        client.last_firing_time = now + COOP_DAMAGE_FIRING_TIME;
        client.gun_frame++;
        handleFiring(ent, FRAME_IDLE_FIRST, fireOnFireFrame, now);
    }
}

/**
 * Weapon_Generic as id's 3.21 p_weapon.c has it: one gun frame per server frame (100 ms), no think
 * times or fire buffering; attack while READY starts the fire frames at once and the weapon fires on
 * the frames in fire_frames. (The rerelease steps by weapon_think_time instead.)
 */
export function Weapon_Generic321(
    ent: Entity, FRAME_ACTIVATE_LAST: number, FRAME_FIRE_LAST: number, FRAME_IDLE_LAST: number, FRAME_DEACTIVATE_LAST: number,
    pause_frames: number[] | null, fire_frames: number[] | null, fire: (ent: Entity) => void, sys: EntitySystem,
    /** 3.21's fire functions step ps.gunframe themselves; the port's single-shot ones (rerelease) do not, so we do it here */
    firesStepTheFrame = false,
) {
    const client = ent.client!;
    const FRAME_FIRE_FIRST = FRAME_ACTIVATE_LAST + 1;
    const FRAME_IDLE_FIRST = FRAME_FIRE_LAST + 1;
    const FRAME_DEACTIVATE_FIRST = FRAME_IDLE_LAST + 1;
    if (!canAnimate(ent)) return;

    if (client.weaponstate === WeaponStateEnum.WEAPON_DROPPING) {
        if (client.gun_frame === FRAME_DEACTIVATE_LAST) {
            ChangeWeapon(ent, undefined, sys);
            return;
        }
        if (FRAME_DEACTIVATE_LAST - client.gun_frame === 4) putAwayAnimation(ent);
        client.gun_frame++;
        return;
    }

    if (client.weaponstate === WeaponStateEnum.WEAPON_ACTIVATING) {
        if (client.gun_frame === FRAME_ACTIVATE_LAST) {
            client.weaponstate = WeaponStateEnum.WEAPON_READY;
            client.gun_frame = FRAME_IDLE_FIRST;
            return;
        }
        client.gun_frame++;
        return;
    }

    if (client.newWeapon && client.weaponstate !== WeaponStateEnum.WEAPON_FIRING) {
        client.weaponstate = WeaponStateEnum.WEAPON_DROPPING;
        client.gun_frame = FRAME_DEACTIVATE_FIRST;
        if (FRAME_DEACTIVATE_LAST - FRAME_DEACTIVATE_FIRST < 4) putAwayAnimation(ent);
        return;
    }

    if (client.weaponstate === WeaponStateEnum.WEAPON_READY) {
        if (((client.latched_buttons ?? 0) | client.buttons) & BUTTON_ATTACK) {
            client.latched_buttons = (client.latched_buttons ?? 0) & ~BUTTON_ATTACK;
            if (hasAmmoForShot(ent)) {
                client.gun_frame = FRAME_FIRE_FIRST;
                client.weaponstate = WeaponStateEnum.WEAPON_FIRING;
                attackAnimation(ent);
            } else {
                if (sys.timeSeconds >= (ent.pain_debounce_time ?? 0)) {
                    sys.sound(ent, SoundChannel.Voice, 'weapons/noammo.wav', 1, ATTN_NORM, 0);
                    ent.pain_debounce_time = sys.timeSeconds + 1;
                }
                NoAmmoWeaponChange(ent, sys);
            }
        } else {
            if (client.gun_frame === FRAME_IDLE_LAST) {
                client.gun_frame = FRAME_IDLE_FIRST;
                return;
            }
            if (pause_frames) {
                for (const frame of pause_frames) {
                    if (client.gun_frame === frame && sys.rng.irandom(16)) return;
                }
            }
            client.gun_frame++;
            return;
        }
    }

    if (client.weaponstate === WeaponStateEnum.WEAPON_FIRING) {
        let fired = false;
        for (const frame of fire_frames ?? []) {
            if (client.gun_frame === frame) {
                Weapon_PowerupSound(ent, sys);
                fire(ent);
                if (!firesStepTheFrame) client.gun_frame++;
                fired = true;
                break;
            }
        }
        if (!fired) client.gun_frame++;
        if (client.gun_frame === FRAME_IDLE_FIRST + 1) client.weaponstate = WeaponStateEnum.WEAPON_READY;
    }
}

/**
 * Weapon_Repeating (rerelease p_weapon.cpp), for weapons that fire every frame while attack is held
 * (machinegun, chaingun, hyperblaster): the fire function steps the gun frame itself and decides
 * when to stop.
 */
export function Weapon_Repeating(
    ent: Entity,
    FRAME_ACTIVATE_LAST: number,
    FRAME_FIRE_LAST: number,
    FRAME_IDLE_LAST: number,
    FRAME_DEACTIVATE_LAST: number,
    pause_frames: number[] | null,
    fire: (ent: Entity) => void,
    sys: EntitySystem
) {
    if (!ent.client) return;
    const client = ent.client;
    const now = sys.timeSeconds;
    const FRAME_IDLE_FIRST = FRAME_FIRE_LAST + 1;
    const FRAME_DEACTIVATE_FIRST = FRAME_IDLE_LAST + 1;

    if (!canAnimate(ent)) return;
    if (handleDropping(ent, FRAME_DEACTIVATE_LAST, now, sys)) return;
    if (handleActivating(ent, FRAME_ACTIVATE_LAST, FRAME_IDLE_FIRST, now)) return;
    if (handleNewWeapon(ent, FRAME_DEACTIVATE_FIRST, FRAME_DEACTIVATE_LAST, now)) return;
    if (handleReady(ent, sys, FRAME_IDLE_FIRST, FRAME_IDLE_LAST, pause_frames, now) === READY_CHANGING) return;

    if (client.weaponstate === WeaponStateEnum.WEAPON_FIRING && reached(client.weapon_think_time, now)) {
        client.last_firing_time = now + COOP_DAMAGE_FIRING_TIME;
        handleFiring(ent, FRAME_IDLE_FIRST, () => fire(ent), now);
        if (client.weapon_thunk) client.weapon_think_time = (client.weapon_think_time ?? now) + sys.frameTimeSeconds;
    }
}

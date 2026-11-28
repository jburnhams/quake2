import { Entity, MoveType, Solid, DeadFlag } from './entity.js';
import { createPlayerInventory, WeaponId, clearExpiredPowerups, PowerupId } from '../inventory/playerInventory.js';
import { createPlayerWeaponStates } from '../combat/weapons/state.js';
import { WEAPON_ITEMS } from '../inventory/items.js';
import { throwGibs } from './gibs.js';
import { DamageMod, damageModName } from '../combat/damageMods.js';
import { EntitySystem } from './system.js';
import { ClientObituary } from '../combat/obituary.js';
import {
    FRAME_death101, FRAME_death106,
    FRAME_death201, FRAME_death206,
    FRAME_death301, FRAME_death306,
    FRAME_crdeath1, FRAME_crdeath5,
    FRAME_pain101, FRAME_pain104,
    FRAME_pain201, FRAME_pain204,
    FRAME_pain301, FRAME_pain304,
    FRAME_crpain1, FRAME_crpain4,
    FRAME_run1, FRAME_run6,
    FRAME_stand01, FRAME_stand40,
    ANIM_BASIC, ANIM_DEATH, ANIM_PAIN, ANIM_REVERSE, ANIM_ATTACK
} from './player_anim.js';
import { checkPlayerFlagDrop } from '../modes/ctf/integration.js';
import { EntityDamageFlags, DamageFlags } from '../combat/damageFlags.js';
import { updateCtfScoreboard } from '../modes/ctf/scoreboard.js';
import { T_Damage, Damageable } from '../combat/damage.js';
import { ZERO_VEC3, subtractVec3, normalizeVec3, dotVec3, angleVectors, createRandomGenerator } from '@quake2ts/shared';

export function P_PlayerThink(ent: Entity, sys: EntitySystem) {
    if (!ent.client) return;

    // (the damage alpha fades in SV_CalcBlend)

    // Decay damage indicators
    if (ent.client.damage_indicators && ent.client.damage_indicators.length > 0) {
        // Decrease strength
        for (let i = 0; i < ent.client.damage_indicators.length; i++) {
            ent.client.damage_indicators[i].strength -= 0.1 * 2.0; // Same rate as alpha?
        }
        // Filter out dead ones
        ent.client.damage_indicators = ent.client.damage_indicators.filter(ind => ind.strength > 0);
    }

    // (the view kick and the body's animation frame are ClientEndServerFrame's, in player/view.ts)
}

/** For callers without the game (unit tests): the game's own RNG is used whenever it is given. */
const fallbackRandom = createRandomGenerator();

/** player_pain: the player's pain is handled at the end of the frame, in P_DamageFeedback. */
export function player_pain(_self: Entity, _other: Entity | null, _kick: number, _damage: number, _now?: number, _sys?: EntitySystem) {}

export function player_die(self: Entity, inflictor: Entity | null, attacker: Entity | null, damage: number, point: any, mod: DamageMod, sys?: EntitySystem) {
    self.deadflag = DeadFlag.Dead;
    self.solid = Solid.Not;
    self.movetype = MoveType.Toss;
    self.takedamage = false; // Can be gibbed? If dead, further damage usually gibs.

    // CTF: Drop flag if carrying
    if (sys) {
        checkPlayerFlagDrop(self, sys);
    }

    // Check for gibbing
    if (self.health < -40 && sys) {
        throwGibs(sys, self.origin, damage);
        return; // No death anim if gibbed
    }

    // Death animation
    if (self.client) {
        self.client.anim_priority = ANIM_DEATH;
        const r = (sys?.rng ?? fallbackRandom).frandom();
        if (r < 0.33) {
            self.frame = FRAME_death101;
            self.client.anim_end = FRAME_death106;
        } else if (r < 0.66) {
            self.frame = FRAME_death201;
            self.client.anim_end = FRAME_death206;
        } else {
            self.frame = FRAME_death301;
            self.client.anim_end = FRAME_death306;
        }
    } else {
        self.frame = 0;
    }

    // Obituaries
    if (sys) {
        ClientObituary(self, inflictor, attacker, mod, sys);
        sys.scriptHooks?.onPlayerDeath?.(self, inflictor, attacker, damage);
    }

    // Weapon drop (optional)

    // Respawn logic?
    // In SP, player death usually restarts level.
    // We need `game` context to restart level?
}

export function player_think(self: Entity, sys: EntitySystem) {
    if (!self.client) return;

    // Check for respawn if dead
    if (self.deadflag) {
        // Wait for any button press
        // Also ensure a minimum delay after death so they don't accidentally respawn instantly
        // In Q2, there's usually a short delay or checks on specific buttons
        if (self.client.buttons) {
             // Try to respawn
             if (sys.game && sys.game.respawn) {
                 sys.game.respawn(self);
                 return;
             }
        }

        // Continue animation or dead frame logic
        P_PlayerThink(self, sys);

        self.nextthink = sys.timeSeconds + 0.1;
        sys.scheduleThink(self, self.nextthink);
        return;
    }

    // Check powerups
    const nowMs = sys.timeSeconds * 1000;

    // (Invulnerability is T_Damage's check of invincible_time, not god mode)

    // Quad/Double Damage Sound
    // Ref: rerelease/p_weapon.cpp:656 Weapon_PowerupSound
    const quadTime = self.client.quad_time || 0;
    const doubleTime = self.client.double_time || 0;
    const soundTime = self.client.quadsound_time || 0;

    if ((quadTime > sys.timeSeconds) || (doubleTime > sys.timeSeconds)) {
        if (soundTime < sys.timeSeconds) {
            self.client.quadsound_time = sys.timeSeconds + 1.0;
            sys.sound(self, 2, 'items/damage3.wav', 1, 1, 0); // CHAN_ITEM = 2
        }
    }

    // Warn about expiration
    for (const [id, expiresAt] of self.client.inventory.powerups.entries()) {
        if (expiresAt === null) continue;

        const remaining = (expiresAt - nowMs) / 1000;

        // Warning sound at 4 seconds remaining
        // Standard behavior: play a sound when countdown is low.
        // We check if the fractional part is small enough to trigger once per second.
        // Since think interval is 0.1s, we use < 0.1 window.
        if (remaining <= 4 && remaining > 0) {
            if ((remaining % 1.0) < 0.1) {
                 // Use a generic powerup sound or specific one if available.
                 // 'misc/power1.wav' is often used for powerup wearoff/warning.
                 sys.sound(self, 0, 'misc/power1.wav', 1, 1, 0);
            }
        }
    }

    clearExpiredPowerups(self.client.inventory, nowMs);

    // Weapon think
    const weaponId = self.client.inventory.currentWeapon;
    if (weaponId) {
        const weaponItem = Object.values(WEAPON_ITEMS).find(item => item.weaponId === weaponId);
        if (weaponItem) {
            // Update gunindex for client rendering
            // ChangeWeapon's ps.gunindex = gi.modelindex(view_model).
            if (weaponItem.viewModel) {
                 const idx = sys.modelIndex(weaponItem.viewModel);
                 if (idx > 0) {
                     self.client.gunindex = idx;
                 }
            }

            // Update ammo count cache
            if (weaponItem.ammoType !== null) {
                self.client.currentAmmoCount = self.client.inventory.ammo.counts[weaponItem.ammoType];
            } else {
                self.client.currentAmmoCount = 0;
            }

            // The weapon itself runs every server frame (weaponBeginServerFrame), not here.
        }
    }

    // Player Animation
    P_PlayerThink(self, sys);

    // (drowning, lava and slime are P_WorldEffects', in ClientEndServerFrame)

    // Update CTF Scoreboard/HUD if appropriate
    if (sys.deathmatch && (sys.configStringIndex ? sys.configStringIndex("pics/ctf_r.pcx") > 0 : true)) {
         // Naive check for CTF mode: if ctf pics are loaded or just generally checking deathmatch and flag presence
         // A better check would be sys.game.ctf or checking for flag entities once.
         // For now, let's call it and let it handle null checks.
         updateCtfScoreboard(self, sys);
    }

    self.nextthink = sys.timeSeconds + 0.1;
    sys.scheduleThink(self, self.nextthink);
}

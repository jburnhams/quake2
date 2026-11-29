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
    FRAME_death301, FRAME_death308,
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
import { ZERO_VEC3, subtractVec3, normalizeVec3, dotVec3, angleVectors, createRandomGenerator, PmFlag, PmType, RenderFx, ATTN_NORM, SoundChannel } from '@quake2ts/shared';
import { ServerFlags, EntityFlags, EntityEffects } from './entity.js';
import { PlayerTrail_Destroy } from '../player/trail.js';
import { ThrowGibs, VelocityForDamage } from './monsters/support.js';

const CHAN_VOICE = SoundChannel.Voice;
const CHAN_BODY = SoundChannel.Body;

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

/** LookAtKiller: the yaw the dead player's view turns to. */
function LookAtKiller(self: Entity, inflictor: Entity | null, attacker: Entity | null, sys: EntitySystem): void {
    const client = self.client!;
    let dir: { x: number; y: number };
    if (attacker && attacker !== sys.world && attacker !== self) {
        dir = { x: Math.fround(attacker.origin.x - self.origin.x), y: Math.fround(attacker.origin.y - self.origin.y) };
    } else if (inflictor && inflictor !== sys.world && inflictor !== self) {
        dir = { x: Math.fround(inflictor.origin.x - self.origin.x), y: Math.fround(inflictor.origin.y - self.origin.y) };
    } else {
        client.killer_yaw = self.angles.y;
        return;
    }
    // PMM - fixed to correct for pitch of 0
    if (dir.x) client.killer_yaw = Math.fround(DEG_PER_RADIAN * Math.fround(Math.atan2(dir.y, dir.x)));
    else if (dir.y > 0) client.killer_yaw = 90;
    else if (dir.y < 0) client.killer_yaw = 270;
    else client.killer_yaw = 0;
}
const DEG_PER_RADIAN = Math.fround(180 / Math.fround(Math.PI));

/** ThrowClientHead: the player (or a body in the queue) becomes its head. */
function ThrowClientHead(self: Entity, damage: number, sys: EntitySystem): void {
    let gibname: string;
    if (sys.rng.irandom(2) === 0) {
        gibname = 'models/objects/gibs/head2/tris.md2';
        self.skin = 1; // second skin is player
    } else {
        gibname = 'models/objects/gibs/skull/tris.md2';
        self.skin = 0;
    }
    self.origin = { ...self.origin, z: self.origin.z + 32 };
    self.frame = 0;
    self.modelindex = sys.modelIndex(gibname);
    self.mins = { x: -16, y: -16, z: 0 };
    self.maxs = { x: 16, y: 16, z: 16 };

    self.takedamage = true; // [Paril-KEX] allow takedamage so we get crushed
    self.solid = Solid.Trigger; // [Paril-KEX] make 'trigger' so we still move but don't block shots/explode
    self.svflags |= ServerFlags.DeadMonster;
    self.effects = EntityEffects.Gib;
    self.renderfx |= RenderFx.IrVisible;
    self.sound = 0;
    self.flags |= EntityFlags.NoKnockback | EntityFlags.NoDamageEffects;

    self.movetype = MoveType.Bounce;
    const vd = VelocityForDamage(damage, sys);
    self.velocity = { x: Math.fround(self.velocity.x + vd.x), y: Math.fround(self.velocity.y + vd.y), z: Math.fround(self.velocity.z + vd.z) };

    if (self.client) {
        // bodies in the queue don't have a client anymore
        self.client.anim_priority = ANIM_DEATH;
        self.client.anim_end = self.frame;
    } else {
        self.think = undefined;
        self.nextthink = 0;
    }
    sys.linkentity(self);
}

const DEATH_SOUNDS = ['*death1.wav', '*death2.wav', '*death3.wav', '*death4.wav'];

/**
 * player_die, from the rerelease p_client.cpp. Not ported: the deathmatch weapon toss and scores,
 * coop's inventory and lives, and the Rogue spheres and trackers' pain daemons.
 */
export function player_die(self: Entity, inflictor: Entity | null, attacker: Entity | null, damage: number, _point: any, mod: DamageMod, sys?: EntitySystem) {
    if (!sys) {
        self.deadflag = DeadFlag.Dead;
        return;
    }
    const client = self.client;
    PlayerTrail_Destroy(self, sys);

    self.avelocity = { x: 0, y: 0, z: 0 };
    self.takedamage = true;
    self.movetype = MoveType.Toss;
    self.modelindex2 = 0; // remove linked weapon model
    // (modelindex3, the linked ctf flag: the port keeps none on the entity)
    self.angles = { x: 0, y: self.angles.y, z: 0 };
    self.sound = 0;
    if (client) client.weapon_sound = 0;
    self.maxs = { ...self.maxs, z: -8 };
    self.svflags |= ServerFlags.DeadMonster;

    if (!self.deadflag && client) {
        client.respawn_time = Math.round(sys.timeSeconds * 1000 + 1000) / 1000;
        LookAtKiller(self, inflictor, attacker, sys);
        client.pm_type = PmType.Dead;
        ClientObituary(self, inflictor, attacker, mod, sys);
        // ZOID
        checkPlayerFlagDrop(self, sys);
    }
    sys.scriptHooks?.onPlayerDeath?.(self, inflictor, attacker, damage);

    // remove powerups
    if (client) {
        client.quad_time = 0;
        client.invincible_time = 0;
        client.breather_time = 0;
        client.enviro_time = 0;
        client.invisible_time = 0;
        client.quadfire_time = 0;
        client.double_time = 0;
    }
    self.flags &= ~EntityFlags.PowerArmor;

    // if we've been killed by the tracker, GIB!
    if (mod === DamageMod.TRACKER) {
        self.health = -100;
        damage = 400;
    }

    if (self.health < -40) {
        if (!(self.flags & EntityFlags.NoGib)) {
            sys.sound(self, CHAN_BODY, 'misc/udeath.wav', 1, ATTN_NORM, 0);
            // more meaty gibs for your dollar!
            if (sys.deathmatch && self.health < -80) ThrowGibs(self, damage, [{ count: 4, name: 'models/objects/gibs/sm_meat/tris.md2' }], sys);
            ThrowGibs(self, damage, [{ count: 4, name: 'models/objects/gibs/sm_meat/tris.md2' }], sys);
        }
        self.flags &= ~EntityFlags.NoGib;
        ThrowClientHead(self, damage, sys);
        if (client) {
            client.anim_priority = ANIM_DEATH;
            client.anim_end = 0;
        }
        self.takedamage = false;
    } else if (!self.deadflag && client) {
        // start a death animation
        client.anim_priority = ANIM_DEATH;
        if (client.pm_flags & PmFlag.Ducked) {
            self.frame = FRAME_crdeath1 - 1;
            client.anim_end = FRAME_crdeath5;
        } else {
            switch (sys.rng.irandom(3)) {
                case 0:
                    self.frame = FRAME_death101 - 1;
                    client.anim_end = FRAME_death106;
                    break;
                case 1:
                    self.frame = FRAME_death201 - 1;
                    client.anim_end = FRAME_death206;
                    break;
                default:
                    self.frame = FRAME_death301 - 1;
                    client.anim_end = FRAME_death308;
                    break;
            }
        }
        sys.sound(self, CHAN_VOICE, DEATH_SOUNDS[sys.rng.irandom(DEATH_SOUNDS.length)]!, 1, ATTN_NORM, 0);
        client.anim_time = 0;
    }

    self.deadflag = DeadFlag.Dead;
    sys.linkentity(self);
}

export function player_think(self: Entity, sys: EntitySystem) {
    if (!self.client) return;

    // A dead player respawns from ClientBeginServerFrame (combat/weapons/think.ts).
    if (self.deadflag) {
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

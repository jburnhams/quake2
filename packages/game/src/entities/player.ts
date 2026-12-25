import { saveableMap } from '../save/saveable.js';
import { Entity, MoveType, Solid, DeadFlag } from './entity.js';
import { createPlayerInventory, WeaponId, clearExpiredPowerups, PowerupId, resetInventory } from '../inventory/playerInventory.js';
import { createPlayerWeaponStates } from '../combat/weapons/state.js';
import { WEAPON_ITEMS } from '../inventory/items.js';
import { throwGibs } from './gibs.js';
import { DamageMod, damageModName } from '../combat/damageMods.js';
import { EntitySystem } from './system.js';
import { ClientObituary } from '../combat/obituary.js';
import { TossClientWeapon } from '../player/commands.js';
import { toggleScoreboard } from '../player/scoreboard.js';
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
import { RemoveAttackingPainDaemons } from './tracker.js';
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

/** 3.21 p_client.c player_die's static death-animation counter, scoped per game instance. */
const deathAnimCounter321 = saveableMap('deathAnimCounter321', new WeakMap<EntitySystem, number>());

/** ThrowClientHead: the player (or a body in the queue) becomes its head. */
export function ThrowClientHead(self: Entity, damage: number, sys: EntitySystem): void {
    let gibname: string;
    if (sys.ruleset === 'v321' ? (sys.rng.irandomUint32() & 1) !== 0 : sys.rng.irandom(2) === 0) {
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

    if (sys.ruleset === 'v321') {
        self.takedamage = false;
        self.solid = Solid.Not;
    } else {
        self.takedamage = true; // [Paril-KEX] allow takedamage so we get crushed
        self.solid = Solid.Trigger; // [Paril-KEX] make 'trigger' so we still move but don't block shots/explode
        self.svflags |= ServerFlags.DeadMonster;
        self.renderfx |= RenderFx.IrVisible;
    }
    self.effects = EntityEffects.Gib;
    self.sound = 0;
    self.flags |= EntityFlags.NoKnockback | (sys.ruleset === 'v321' ? 0 : EntityFlags.NoDamageEffects);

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
 * player_die, from the rerelease p_client.cpp. Not ported: deathmatch scores,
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
        if (sys.ruleset !== 'v321') {
            TossClientWeapon(self, sys);
            // show the scores (Cmd_Help_f)
            if (sys.deathmatch && !(client as { showscores?: boolean }).showscores) toggleScoreboard(self, sys);
        }
        checkPlayerFlagDrop(self, sys);
        if (sys.ruleset === 'v321') {
            // 3.21 p_client.c:533-540: clear inventory on death (preserving keys in coop)
            // so same-frame damage after death does not get absorbed by armor.
            // Preserve currentWeapon until death weapon cleanup completes (e.g. grenade frame 12).
            const heldWeapon = client.inventory.currentWeapon;
            if (sys.coop) {
                const keys = new Set(client.inventory.keys);
                resetInventory(client.inventory);
                for (const key of keys) {
                    client.inventory.keys.add(key);
                }
            } else {
                resetInventory(client.inventory);
            }
            client.inventory.currentWeapon = heldWeapon;
        }
    }
    sys.scriptHooks?.onPlayerDeath?.(self, inflictor, attacker, damage);

    // make sure no trackers are still hurting us.
    if (client?.tracker_pain_time && sys.ruleset !== 'v321') RemoveAttackingPainDaemons(self, sys);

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
            // 3.21 p_client.c:563 cycles static `i = (i + 1) % 3` without consuming RNG.
            let animIdx: number;
            if (sys.ruleset === 'v321') {
                animIdx = ((deathAnimCounter321.get(sys) ?? 0) + 1) % 3;
                deathAnimCounter321.set(sys, animIdx);
            } else {
                animIdx = sys.rng.irandom(3);
            }
            switch (animIdx) {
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

    // (the powerups' sounds are Weapon_PowerupSound's, on each shot, and SV_CalcBlend's as they
    // begin to fade: there is no sound on a timer here)
    clearExpiredPowerups(self.client.inventory, nowMs);

    // Weapon think
    const weaponId = self.client.inventory.currentWeapon;
    if (weaponId) {
        const weaponItem = Object.values(WEAPON_ITEMS).find(item => item.weaponId === weaponId);
        if (weaponItem) {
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

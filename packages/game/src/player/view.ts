/**
 * ClientEndServerFrame, ported from the rerelease p_view.cpp, with the weapon kick helpers of
 * p_weapon.cpp (P_AddWeaponKick, P_CurrentKickAngles, P_CurrentKickOrigin) and P_FallingDamage
 * from p_client.cpp.
 *
 * At the end of every server frame the player's entity is turned to face where it looks, the view
 * gets its kick, bob and fall (ps.kick_angles, ps.viewoffset), the gun its sway (ps.gunangles,
 * ps.gunoffset), and the body its animation frame. The view state lives on the client as the
 * rerelease's player_state_t does (`client.ps`).
 *
 * Not ported yet (the second half of slice 2: damage, HUD and weapons): P_DamageFeedback,
 * SV_CalcBlend, G_SetStats, G_SetClientEvent, G_SetClientEffects, G_SetClientSound and
 * P_WorldEffects, which the port's player think still does its own way. Not ported: the CTF,
 * spectator, bot, fog, compass, mega health, coop and lag compensation parts.
 */
import { angleVectors, type Vec3 } from '@quake2ts/shared';
import { PmFlag } from '@quake2ts/shared';
import { T_Damage, type Damageable } from '../combat/damage.js';
import { DamageFlags } from '../combat/damageFlags.js';
import { DamageMod } from '../combat/damageMods.js';
import { MoveType, type Entity } from '../entities/entity.js';
import {
  ANIM_BASIC,
  ANIM_DEATH,
  ANIM_JUMP,
  ANIM_PAIN,
  ANIM_REVERSED,
  ANIM_WAVE,
  FRAME_crpain1,
  FRAME_crpain4,
  FRAME_crstnd01,
  FRAME_crstnd19,
  FRAME_crwalk1,
  FRAME_crwalk2,
  FRAME_crwalk6,
  FRAME_jump1,
  FRAME_jump2,
  FRAME_jump3,
  FRAME_jump4,
  FRAME_jump6,
  FRAME_pain301,
  FRAME_pain304,
  FRAME_run1,
  FRAME_run6,
  FRAME_stand01,
  FRAME_stand40,
} from '../entities/player_anim.js';
import type { EntitySystem } from '../entities/system.js';
import { WEAPON_ITEMS } from '../inventory/items.js';
import type { WeaponId } from '../inventory/playerInventory.js';
import { ITEMLIST } from '../items/itemlist.js';

/** MODELINDEX_PLAYER: the entity uses the model its skin names. */
export const MODELINDEX_PLAYER = 255;

/** entity_event_t values the player's frame sets. */
export const EV_FOOTSTEP = 2;
export const EV_FALLSHORT = 4;
export const EV_FALL = 5;
export const EV_FALLFAR = 6;

/** water_level_t */
const WATER_FEET = 1;
const WATER_WAIST = 2;
const WATER_UNDER = 3;

/** The cvars p_view.cpp reads, at their defaults (g_main.cpp). */
const RUN_PITCH = 0.002;
const RUN_ROLL = 0.005;
const BOB_UP = 0.005;
const BOB_PITCH = 0.002;
const BOB_ROLL = 0.002;
const SV_ROLLANGLE = 2;
const SV_ROLLSPEED = 200;

/** FRAME_TIME_MS, and the view pitching times (g_local.h), in seconds. */
const FRAME_TIME_MS = 25;
const DAMAGE_TIME_SLACK = (100 - FRAME_TIME_MS) / 1000;
const DAMAGE_TIME = 0.5 + DAMAGE_TIME_SLACK;
const FALL_TIME = 0.3 + DAMAGE_TIME_SLACK;
/** 10_hz: the player model animates at 10 frames a second. */
const ANIM_STEP = 0.1;

const ZERO: Vec3 = { x: 0, y: 0, z: 0 };
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
const f = Math.fround;
/** A level time plus a span, in whole milliseconds as gtime_t keeps it, so times compare exactly. */
const later = (now: number, seconds: number) => Math.round((now + seconds) * 1000) / 1000;

/** The rerelease's player_state_t view fields, kept on the client. */
export interface PlayerViewState {
  viewangles: Vec3;
  viewoffset: Vec3;
  kick_angles: Vec3;
  gunangles: Vec3;
  gunoffset: Vec3;
}

export function createPlayerViewState(): PlayerViewState {
  return { viewangles: { ...ZERO }, viewoffset: { ...ZERO }, kick_angles: { ...ZERO }, gunangles: { ...ZERO }, gunoffset: { ...ZERO } };
}

/** The client's view state, made (or filled in, for a client built without some of it) on first use. */
export function viewState(client: { ps?: Partial<PlayerViewState> }): PlayerViewState {
  const ps = (client.ps ??= createPlayerViewState());
  for (const [k, v] of Object.entries(createPlayerViewState()) as [keyof PlayerViewState, Vec3][]) ps[k] ??= v;
  return ps as PlayerViewState;
}

/** client->kick: a weapon's kick, spread over 200 ms. */
export interface WeaponKick {
  origin: Vec3;
  angles: Vec3;
  total: number;
  time: number;
}

/** P_AddWeaponKick */
export function P_AddWeaponKick(ent: Entity, origin: Vec3, angles: Vec3, sys: EntitySystem): void {
  if (!ent.client) return;
  ent.client.kick = { origin: { ...origin }, angles: { ...angles }, total: 0.2, time: later(sys.timeSeconds, 0.2) };
}

/** P_CurrentKickFactor: what is left of the kick, 1 when it starts and 0 when done. */
function currentKickFactor(ent: Entity, sys: EntitySystem): number {
  const kick = ent.client?.kick;
  if (!kick || kick.time < sys.timeSeconds) return 0;
  return (kick.time - sys.timeSeconds) / kick.total;
}

/** P_CurrentKickAngles */
export function P_CurrentKickAngles(ent: Entity, sys: EntitySystem): Vec3 {
  const k = currentKickFactor(ent, sys);
  const a = ent.client?.kick?.angles ?? ZERO;
  return { x: a.x * k, y: a.y * k, z: a.z * k };
}

/** P_CurrentKickOrigin */
export function P_CurrentKickOrigin(ent: Entity, sys: EntitySystem): Vec3 {
  const k = currentKickFactor(ent, sys);
  const o = ent.client?.kick?.origin ?? ZERO;
  return { x: o.x * k, y: o.y * k, z: o.z * k };
}

/** The frame's shared values (p_view.cpp's file statics). */
interface Frame {
  forward: Vec3;
  right: Vec3;
  up: Vec3;
  xyspeed: number;
  bobcycle: number;
  bobfracsin: number;
}

/**
 * bobmove: p_view.cpp's file static. In the air it keeps the last value it had on the ground, so
 * the bob carries on through a jump.
 */
let bobmove = 0;

/** SV_CalcRoll */
function calcRoll(velocity: Vec3, fr: Frame): number {
  let side = dot(velocity, fr.right);
  const sign = side < 0 ? -1 : 1;
  side = Math.abs(side);
  if (side < SV_ROLLSPEED) side = (side * SV_ROLLANGLE) / SV_ROLLSPEED;
  else side = SV_ROLLANGLE;
  return side * sign;
}

/** The share of a view kick still to come, with the 75 ms of slack the rerelease adds. */
function kickRatio(until: number, total: number, now: number): number {
  const diff = until - now;
  if (diff > total - DAMAGE_TIME_SLACK) return (total - diff) / DAMAGE_TIME_SLACK;
  return diff / (total - DAMAGE_TIME_SLACK);
}

/** SV_CalcViewOffset */
function calcViewOffset(ent: Entity, fr: Frame, sys: EntitySystem): void {
  const client = ent.client!;
  const ps = client.ps!;
  const now = sys.timeSeconds;
  const ducked = !!(client.pm_flags & PmFlag.Ducked) && !!ent.groundentity;

  // base angles
  let angles: { x: number; y: number; z: number };
  if (ent.deadflag) {
    // if dead, fix the angle and don't add any kick
    angles = { ...ZERO };
    ps.viewangles = { x: -15, y: client.killer_yaw ?? 0, z: 40 };
  } else {
    // add angles based on weapon kick
    angles = P_CurrentKickAngles(ent, sys);

    // add angles based on damage kick
    if ((client.v_dmg_time ?? 0) > now) {
      const ratio = kickRatio(client.v_dmg_time!, DAMAGE_TIME, now);
      angles.x += ratio * (client.v_dmg_pitch ?? 0);
      angles.z += ratio * (client.v_dmg_roll ?? 0);
    }

    // add pitch based on fall kick
    if ((client.fall_time ?? 0) > now) {
      const ratio = kickRatio(client.fall_time!, FALL_TIME, now);
      angles.x += ratio * (client.fall_value ?? 0);
    }

    // add angles based on velocity
    let delta = dot(ent.velocity, fr.forward);
    angles.x += delta * RUN_PITCH;
    delta = dot(ent.velocity, fr.right);
    angles.z += delta * RUN_ROLL;

    // add angles based on bob
    delta = fr.bobfracsin * BOB_PITCH * fr.xyspeed;
    if (ducked) delta *= 6; // crouching
    delta = Math.min(delta, 1.2);
    angles.x += delta;
    delta = fr.bobfracsin * BOB_ROLL * fr.xyspeed;
    if (ducked) delta *= 6; // crouching
    delta = Math.min(delta, 1.2);
    if (fr.bobcycle & 1) delta = -delta;
    angles.z += delta;

    // add earthquake angles
    if ((client.quake_time ?? 0) > now) {
      const factor = Math.min(1, (client.quake_time! / now) * 0.25);
      angles.x += sys.rng.crandomOpen() * factor;
      angles.z += sys.rng.crandomOpen() * factor;
      angles.y += sys.rng.crandomOpen() * factor;
    }
  }

  // [Paril-KEX] clamp angles
  ps.kick_angles = { x: clamp(angles.x, -31, 31), y: clamp(angles.y, -31, 31), z: clamp(angles.z, -31, 31) };

  // base origin
  const v = { x: 0, y: 0, z: 0 };

  // add fall height
  if ((client.fall_time ?? 0) > now) {
    const ratio = kickRatio(client.fall_time!, FALL_TIME, now);
    v.z -= ratio * (client.fall_value ?? 0) * 0.4;
  }

  // add bob height
  let bob = fr.bobfracsin * fr.xyspeed * BOB_UP;
  if (bob > 6) bob = 6;
  v.z += bob;

  // add kick offset
  const kick = P_CurrentKickOrigin(ent, sys);
  v.x += kick.x;
  v.y += kick.y;
  v.z += kick.z;

  // absolutely bound offsets so the view can never be outside the player box
  ps.viewoffset = { x: clamp(v.x, -14, 14), y: clamp(v.y, -14, 14), z: clamp(v.z, -22, 30) };
}

/** SV_CalcGunOffset */
function calcGunOffset(ent: Entity, fr: Frame): void {
  const client = ent.client!;
  const ps = client.ps!;
  // (the heat beam and the grapple don't bob while firing: neither is in the port's weapon list yet)
  if (client.inventory.currentWeapon) {
    // gun angles from bobbing
    const g = { x: fr.xyspeed * fr.bobfracsin * 0.005, y: fr.xyspeed * fr.bobfracsin * 0.01, z: fr.xyspeed * fr.bobfracsin * 0.005 };
    if (fr.bobcycle & 1) {
      g.z = -g.z;
      g.y = -g.y;
    }

    const old = client.oldviewangles ?? ZERO;
    const delta = [old.x - ps.viewangles.x, old.y - ps.viewangles.y, old.z - ps.viewangles.z];
    const slow = (client.slow_view_angles ??= [0, 0, 0]);
    for (let i = 0; i < 3; i++) slow[i]! += delta[i]!;

    // gun angles from delta movement
    const gun = [g.x, g.y, g.z];
    for (let i = 0; i < 3; i++) {
      let d = slow[i]!;
      if (!d) continue;
      if (d > 180) d -= 360;
      if (d < -180) d += 360;
      if (d > 45) d = 45;
      if (d < -45) d = -45;

      // [Sam-KEX] Apply only half-delta. Makes the weapons look less detatched from the player.
      if (i === 2) gun[i]! += 0.1 * d * 0.5;
      else gun[i]! += 0.2 * d * 0.5;

      const reduction = delta[i] ? 0.05 : 0.15;
      if (d > 0) d = Math.max(0, d - FRAME_TIME_MS * reduction);
      else if (d < 0) d = Math.min(0, d + FRAME_TIME_MS * reduction);
      slow[i] = d;
    }

    // [Paril-KEX] cl_rollhack
    ps.gunangles = { x: gun[0]!, y: gun[1]!, z: gun[2] ? -gun[2] : 0 };
  } else {
    ps.gunangles = { ...ZERO };
  }

  // gun height (gun_x, gun_y and gun_z, development tools, are 0)
  ps.gunoffset = { ...ZERO };
}

/** G_SetClientFrame */
function setClientFrame(ent: Entity, fr: Frame, sys: EntitySystem): void {
  if (ent.modelindex !== MODELINDEX_PLAYER) return; // not in the player model
  const client = ent.client!;
  const now = sys.timeSeconds;
  const duck = !!(client.pm_flags & PmFlag.Ducked);
  const run = !!fr.xyspeed;
  const priority = client.anim_priority ?? ANIM_BASIC;
  const animEnd = client.anim_end ?? 0;

  // check for stand/duck and stop/go transitions
  let newanim =
    (duck !== !!client.anim_duck && priority < ANIM_DEATH) ||
    (run !== !!client.anim_run && priority === ANIM_BASIC) ||
    (!ent.groundentity && priority <= ANIM_WAVE);

  if (!newanim) {
    if ((client.anim_time ?? 0) > now) return;
    if (priority & ANIM_REVERSED && ent.frame > animEnd) {
      if ((client.anim_time ?? 0) <= now) {
        ent.frame--;
        client.anim_time = later(now, ANIM_STEP);
      }
      return;
    }
    if (!(priority & ANIM_REVERSED) && ent.frame < animEnd) {
      // continue an animation
      if ((client.anim_time ?? 0) <= now) {
        ent.frame++;
        client.anim_time = later(now, ANIM_STEP);
      }
      return;
    }

    if (priority === ANIM_DEATH) return; // stay there
    if (priority === ANIM_JUMP) {
      if (!ent.groundentity) return; // stay there
      client.anim_priority = ANIM_WAVE;
      if (duck) {
        ent.frame = FRAME_jump6;
        client.anim_end = FRAME_jump4;
        client.anim_priority |= ANIM_REVERSED;
      } else {
        ent.frame = FRAME_jump3;
        client.anim_end = FRAME_jump6;
      }
      client.anim_time = later(now, ANIM_STEP);
      return;
    }
    newanim = true;
  }

  // return to either a running or standing frame
  client.anim_priority = ANIM_BASIC;
  client.anim_duck = duck;
  client.anim_run = run;
  client.anim_time = later(now, ANIM_STEP);

  if (!ent.groundentity) {
    // (the CTF grapple's standing frame is not ported)
    client.anim_priority = ANIM_JUMP;
    if (duck) {
      if (ent.frame !== FRAME_crwalk2) ent.frame = FRAME_crwalk1;
      client.anim_end = FRAME_crwalk2;
    } else {
      if (ent.frame !== FRAME_jump2) ent.frame = FRAME_jump1;
      client.anim_end = FRAME_jump2;
    }
  } else if (run) {
    // running
    if (duck) {
      ent.frame = FRAME_crwalk1;
      client.anim_end = FRAME_crwalk6;
    } else {
      ent.frame = FRAME_run1;
      client.anim_end = FRAME_run6;
    }
  } else if (duck) {
    // standing
    ent.frame = FRAME_crstnd01;
    client.anim_end = FRAME_crstnd19;
  } else {
    ent.frame = FRAME_stand01;
    client.anim_end = FRAME_stand40;
  }
}

/** The distinct vwep models in itemlist order, as worldspawn precaches them (g_spawn.cpp). */
let vwepModels: string[] | undefined;

/** item->vwep_index - level.vwep_offset + 1: where the weapon's vwep model is in that list, from 1. */
function vwepIndex(weapon: WeaponId | undefined): number {
  if (weapon === undefined) return 0;
  vwepModels ??= [...new Set(ITEMLIST.filter((it) => it?.vwep_model).map((it) => it!.vwep_model!.toLowerCase()))];
  const classname = Object.values(WEAPON_ITEMS).find((w) => w.weaponId === weapon)?.id;
  const model = ITEMLIST.find((it) => it?.classname === classname)?.vwep_model?.toLowerCase();
  return model ? vwepModels.indexOf(model) + 1 : 0;
}

/**
 * P_AssignClientSkinnum: the skin of a player model packs the client number, the vwep, the
 * view height, the team and the point-of-interest icon (player_skinnum_t).
 */
export function P_AssignClientSkinnum(ent: Entity): void {
  if (ent.modelindex !== MODELINDEX_PLAYER || !ent.client) return;
  const clientNum = ent.index - 1;
  const vwep = vwepIndex(ent.client.inventory.currentWeapon);
  const viewheight = (ent.client.ps?.viewoffset.z ?? 0) + ent.viewheight;
  const team = 0; // (coop teams every player; team play is not ported)
  const poi = ent.deadflag ? 1 : 0;
  ent.skin = (clientNum & 0xff) | ((vwep & 0xff) << 8) | ((viewheight & 0xff) << 16) | ((team & 0xf) << 24) | ((poi & 0xf) << 28);
}

/** P_FallingDamage: a landing hard enough kicks the view, and harder hurts. */
export function P_FallingDamage(ent: Entity, impactDelta: number, waterlevel: number, onLadder: boolean, sys: EntitySystem): void {
  const client = ent.client;
  if (!client) return;
  // dead stuff can't crater
  if (ent.health <= 0 || ent.deadflag) return;
  if (ent.modelindex !== MODELINDEX_PLAYER) return; // not in the player model
  if (ent.movetype === MoveType.Noclip) return;
  // never take falling damage if completely underwater
  if (waterlevel === WATER_UNDER) return;

  let delta = f(f(impactDelta * impactDelta) * f(0.0001));
  if (waterlevel === WATER_WAIST) delta *= 0.25;
  if (waterlevel === WATER_FEET) delta *= 0.5;
  if (delta < 1) return;

  // restart footstep timer
  client.bobtime = 0;

  if (client.landmark_free_fall) {
    delta = Math.min(30, delta);
    client.landmark_free_fall = false;
  }

  if (delta < 15) {
    if (!onLadder) ent.event = EV_FOOTSTEP;
    return;
  }

  client.fall_value = Math.min(40, delta * 0.5);
  client.fall_time = later(sys.timeSeconds, FALL_TIME);

  if (delta > 30) {
    ent.event = delta >= 55 ? EV_FALLFAR : EV_FALL;
    ent.pain_debounce_time = later(sys.timeSeconds, FRAME_TIME_MS / 1000); // no normal pain sound
    const damage = Math.max(1, Math.trunc((delta - 30) / 2));
    if (!sys.deathmatch) {
      T_Damage(
        ent as unknown as Damageable,
        sys.world as unknown as Damageable,
        sys.world as unknown as Damageable,
        { x: 0, y: 0, z: 1 },
        ent.origin,
        ZERO,
        damage,
        0,
        DamageFlags.NONE,
        DamageMod.FALLING,
        sys.timeSeconds,
        sys.multicast.bind(sys),
      );
    }
  } else {
    ent.event = EV_FALLSHORT;
  }
  // (falling damage noises alert monsters: PlayerNoise is the AI's slice)
}

/** ClientEndServerFrame */
export function ClientEndServerFrame(ent: Entity, sys: EntitySystem): void {
  const client = ent.client;
  if (!client) return;
  const ps = viewState(client);

  // (the intermission's frozen view is not ported)

  const { forward, right, up } = angleVectors(client.v_angle ?? ZERO);
  const fr: Frame = { forward, right, up, xyspeed: 0, bobcycle: 0, bobfracsin: 0 };

  // set model angles from view angles so other things in the world can tell which direction
  // you are looking
  const v = client.v_angle ?? ZERO;
  const pitch = v.x > 180 ? (-360 + v.x) / 3 : v.x / 3;
  ent.angles = { x: pitch, y: v.y, z: 0 };
  // [Paril-KEX] cl_rollhack
  const roll = calcRoll(ent.velocity, fr) * 4;
  ent.angles = { ...ent.angles, z: roll ? -roll : 0 }; // (0, not -0, so a save's JSON reads back the same)

  // calculate speed and cycle to be used for all cyclic walking effects
  fr.xyspeed = Math.sqrt(ent.velocity.x * ent.velocity.x + ent.velocity.y * ent.velocity.y);
  if (fr.xyspeed < 5) {
    bobmove = 0;
    client.bobtime = 0; // start at beginning of cycle again
  } else if (ent.groundentity) {
    // so bobbing only cycles when on ground
    if (fr.xyspeed > 210) bobmove = FRAME_TIME_MS / 400;
    else if (fr.xyspeed > 100) bobmove = FRAME_TIME_MS / 800;
    else bobmove = FRAME_TIME_MS / 1600;
  }
  client.bobtime = f((client.bobtime ?? 0) + bobmove);
  let bobtime = client.bobtime;
  if (client.pm_flags & PmFlag.Ducked && ent.groundentity) bobtime *= 4;
  fr.bobcycle = Math.trunc(bobtime);
  fr.bobfracsin = Math.abs(Math.sin(bobtime * Math.PI));

  // determine the view offsets
  calcViewOffset(ent, fr, sys);

  // determine the gun offsets
  calcGunOffset(ent, fr);

  setClientFrame(ent, fr, sys);

  client.oldvelocity = { ...ent.velocity };
  client.oldviewangles = { ...ps.viewangles };
  client.oldgroundentity = ent.groundentity;

  P_AssignClientSkinnum(ent);
}

/** ChangeWeapon's body animation: the player model lowers and raises the new weapon (pain3). */
export function P_ChangeWeaponAnimation(ent: Entity): void {
  const client = ent.client;
  if (!client) return;
  client.anim_priority = ANIM_PAIN;
  if (client.pm_flags & PmFlag.Ducked) {
    ent.frame = FRAME_crpain1;
    client.anim_end = FRAME_crpain4;
  } else {
    ent.frame = FRAME_pain301;
    client.anim_end = FRAME_pain304;
  }
  client.anim_time = 0;
}

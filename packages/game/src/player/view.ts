import { refreshScoreboard } from './scoreboard.js';
import { saveableMap } from '../save/saveable.js';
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
 * P_DamageFeedback and SV_CalcBlend are in feedback.ts, P_WorldEffects in worldEffects.ts, G_SetStats
 * and G_SetClientSound in hud.ts. Not ported yet: of G_SetClientEffects, the flashlight and dual fire (effects bits 32 and 34, past the 32 the
 * port's effects hold), power armor and the rogue spheres and tracker. Not ported: the CTF,
 * spectator, bot, fog, compass, mega health, coop and lag compensation parts.
 */
import { PlayerNoise, PNOISE_SELF } from '../ai/noise.js';
import { type Vec3 } from '@quake2ts/shared';
import { PmFlag } from '@quake2ts/shared';
import { T_Damage, type Damageable } from '../combat/damage.js';
import { DamageFlags, EntityDamageFlags } from '../combat/damageFlags.js';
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
import { WeaponId } from '../inventory/playerInventory.js';
import { WeaponStateEnum } from '../combat/weapons/state.js';
import { ITEMLIST } from '../items/itemlist.js';
import { P_DamageFeedback, SV_CalcBlend } from './feedback.js';
import { G_PlayerNotifyGoal, G_SetClientSound, G_SetStats, itemOfWeapon } from './hud.js';
import { P_WorldEffects } from './worldEffects.js';

/** MODELINDEX_PLAYER: the entity uses the model its skin names. */
export const MODELINDEX_PLAYER = 255;

/** entity_event_t values the player's frame sets. */
export const EV_FOOTSTEP = 2;
export const EV_FALLSHORT = 3;
export const EV_FALL = 4;
export const EV_FALLFAR = 5;
export const EV_LADDER_STEP = 9;
/** LADDER_SOUND_TIME (g_local.h), in ms */
export const LADDER_SOUND_TIME_MS = 300;

/** effects_t and renderfx_t bits (game.h) G_SetClientEffects uses */
const EF_COLOR_SHELL = 1 << 8;
const EF_POWERSCREEN = 1 << 9;
const EF_QUAD = 1 << 15;
const EF_PENT = 1 << 16;
const EF_DOUBLE = 1 << 27;
const EF_TRACKERTRAIL = 1 << 31;
const RF_SHELL_RED = 1 << 10;
const RF_SHELL_GREEN = 1 << 11;
const RF_SHELL_BLUE = 1 << 12;
const RF_IR_VISIBLE = 1 << 15;
const RF_STAIR_STEP = 1 << 26;
/** INVISIBILITY_TIME (g_local.h), in seconds */
const INVISIBILITY_TIME = 2;

/** water_level_t */
const WATER_FEET = 1;
const WATER_WAIST = 2;
const WATER_UNDER = 3;

/** The cvars p_view.cpp reads, at their defaults (g_main.cpp). */
const RUN_PITCH = 0.002;
// the cvars' values, as the floats cvar_t::value holds
const RUN_PITCH_F = Math.fround(0.002);
const RUN_ROLL_F = Math.fround(0.005);
const BOB_UP_F = Math.fround(0.005);
const BOB_PITCH_F = Math.fround(0.002);
const BOB_ROLL_F = Math.fround(0.002);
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
const f = Math.fround;
/** vec3_t::dot, in floats. */
const dot = (a: Vec3, b: Vec3) => f(f(f(a.x * b.x) + f(a.y * b.y)) + f(a.z * b.z));
/** gtime_t::seconds(): whole milliseconds over 1000, as a float. */
const secondsF = (ms: number) => f(f(ms) / 1000);
const toMs = (seconds: number) => Math.round(seconds * 1000);
/** PIf * 2 / 360, worked out in floats. */
const DEG2RAD_F = f(f(f(Math.PI) * 2) / 360);
/** (M_PI * 2 / 360) in double, as 3.21 q_shared.c:99 computes it before narrowing to float angle. */
const DEG2RAD_321 = (Math.PI * 2) / 360;

/** The rerelease's AngleVectors (q_vec3.h): every step in floats, with sinf and cosf. */
export function angleVectorsF(angles: Vec3): { forward: Vec3; right: Vec3; up: Vec3 } {
  let angle = f(angles.y * DEG2RAD_F);
  const sy = f(Math.sin(angle));
  const cy = f(Math.cos(angle));
  angle = f(angles.x * DEG2RAD_F);
  const sp = f(Math.sin(angle));
  const cp = f(Math.cos(angle));
  angle = f(angles.z * DEG2RAD_F);
  const sr = f(Math.sin(angle));
  const cr = f(Math.cos(angle));
  return {
    forward: { x: f(cp * cy), y: f(cp * sy), z: -sp },
    right: { x: f(f(f(-sr * sp) * cy) + f(-cr * -sy)), y: f(f(f(-sr * sp) * sy) + f(-cr * cy)), z: f(-sr * cp) },
    up: { x: f(f(f(cr * sp) * cy) + f(-sr * -sy)), y: f(f(f(cr * sp) * sy) + f(-sr * cy)), z: f(cr * cp) },
  };
}

/** 3.21's AngleVectors (q_shared.c:93-125): double (M_PI * 2 / 360) narrowed on assignment to float angle. */
export function angleVectors321(angles: Vec3): { forward: Vec3; right: Vec3; up: Vec3 } {
  let angle = f(angles.y * DEG2RAD_321);
  const sy = f(Math.sin(angle));
  const cy = f(Math.cos(angle));
  angle = f(angles.x * DEG2RAD_321);
  const sp = f(Math.sin(angle));
  const cp = f(Math.cos(angle));
  angle = f(angles.z * DEG2RAD_321);
  const sr = f(Math.sin(angle));
  const cr = f(Math.cos(angle));
  return {
    forward: { x: f(cp * cy), y: f(cp * sy), z: -sp },
    right: { x: f(f(f(-sr * sp) * cy) + f(-cr * -sy)), y: f(f(f(-sr * sp) * sy) + f(-cr * cy)), z: f(-sr * cp) },
    up: { x: f(f(f(cr * sp) * cy) + f(-sr * -sy)), y: f(f(f(cr * sp) * sy) + f(-sr * cy)), z: f(cr * cp) },
  };
}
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

/** P_AddWeaponKick (client->kick holds vec3_t floats: the callers' double products are rounded here) */
export function P_AddWeaponKick(ent: Entity, origin: Vec3, angles: Vec3, sys: EntitySystem): void {
  if (!ent.client) return;
  ent.client.kick = { origin: { x: f(origin.x), y: f(origin.y), z: f(origin.z) }, angles: { x: f(angles.x), y: f(angles.y), z: f(angles.z) }, total: 0.2, time: later(sys.timeSeconds, 0.2) };
}

/** P_CurrentKickFactor: what is left of the kick, 1 when it starts and 0 when done. */
function currentKickFactor(ent: Entity, sys: EntitySystem): number {
  const kick = ent.client?.kick;
  if (!kick || toMs(kick.time) < toMs(sys.timeSeconds)) return 0;
  return f(secondsF(toMs(kick.time) - toMs(sys.timeSeconds)) / secondsF(toMs(kick.total)));
}

/** P_CurrentKickAngles */
export function P_CurrentKickAngles(ent: Entity, sys: EntitySystem): Vec3 {
  const k = currentKickFactor(ent, sys);
  const a = ent.client?.kick?.angles ?? ZERO;
  return { x: f(a.x * k), y: f(a.y * k), z: f(a.z * k) };
}

/** P_CurrentKickOrigin */
export function P_CurrentKickOrigin(ent: Entity, sys: EntitySystem): Vec3 {
  const k = currentKickFactor(ent, sys);
  const o = ent.client?.kick?.origin ?? ZERO;
  return { x: f(o.x * k), y: f(o.y * k), z: f(o.z * k) };
}

/** The frame's shared values (p_view.cpp's file statics). */
interface Frame {
  forward: Vec3;
  right: Vec3;
  up: Vec3;
  xyspeed: number;
  bobcycle: number;
  bobcycleRun: number;
  bobfracsin: number;
  bobmove: number;
}

/**
 * bobmove: p_view.cpp's file static. In the air it keeps the last value it had on the ground, so
 * the bob carries on through a jump. Kept per game, as each id process has its own: a second
 * game in this process must not change it.
 */
const bobmoves = saveableMap('bobmove', new WeakMap<EntitySystem, number>());

/** SV_CalcRoll */
function calcRoll(velocity: Vec3, fr: Frame): number {
  let side = dot(velocity, fr.right);
  const sign = side < 0 ? -1 : 1;
  side = Math.abs(side);
  if (side < SV_ROLLSPEED) side = f(f(side * SV_ROLLANGLE) / SV_ROLLSPEED);
  else side = SV_ROLLANGLE;
  return f(side * sign);
}

/** The share of a view kick still to come, with the 75 ms of slack the rerelease adds (gtime_t, floats). */
function kickRatio(until: number, total: number, now: number): number {
  const diff = toMs(until) - toMs(now);
  const totalMs = toMs(total);
  const slackMs = toMs(DAMAGE_TIME_SLACK);
  if (diff > totalMs - slackMs) return f(secondsF(totalMs - diff) / secondsF(slackMs));
  return f(secondsF(diff) / secondsF(totalMs - slackMs));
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
      angles.x = f(angles.x + f(ratio * (client.v_dmg_pitch ?? 0)));
      angles.z = f(angles.z + f(ratio * (client.v_dmg_roll ?? 0)));
    }

    // add pitch based on fall kick
    if ((client.fall_time ?? 0) > now) {
      const ratio = kickRatio(client.fall_time!, FALL_TIME, now);
      angles.x = f(angles.x + f(ratio * (client.fall_value ?? 0)));
    }

    // add angles based on velocity
    let delta = dot(ent.velocity, fr.forward);
    angles.x = f(angles.x + f(delta * RUN_PITCH_F));
    delta = dot(ent.velocity, fr.right);
    angles.z = f(angles.z + f(delta * RUN_ROLL_F));

    // add angles based on bob
    delta = f(f(fr.bobfracsin * BOB_PITCH_F) * fr.xyspeed);
    if (ducked) delta = f(delta * 6); // crouching
    delta = Math.min(delta, f(1.2));
    angles.x = f(angles.x + delta);
    delta = f(f(fr.bobfracsin * BOB_ROLL_F) * fr.xyspeed);
    if (ducked) delta = f(delta * 6); // crouching
    delta = Math.min(delta, f(1.2));
    if (fr.bobcycle & 1) delta = -delta;
    angles.z = f(angles.z + delta);

    // add earthquake angles
    if ((client.quake_time ?? 0) > now) {
      const factor = Math.min(1, f(f(secondsF(toMs(client.quake_time!)) / secondsF(toMs(now))) * f(0.25)));
      angles.x = f(angles.x + f(sys.rng.crandomOpen() * factor));
      angles.z = f(angles.z + f(sys.rng.crandomOpen() * factor));
      angles.y = f(angles.y + f(sys.rng.crandomOpen() * factor));
    }
  }

  // [Paril-KEX] clamp angles
  ps.kick_angles = { x: clamp(angles.x, -31, 31), y: clamp(angles.y, -31, 31), z: clamp(angles.z, -31, 31) };

  // base origin
  const v = { x: 0, y: 0, z: 0 };

  // add fall height
  if ((client.fall_time ?? 0) > now) {
    const ratio = kickRatio(client.fall_time!, FALL_TIME, now);
    v.z = f(v.z - f(f(ratio * (client.fall_value ?? 0)) * f(0.4)));
  }

  // add bob height
  let bob = f(f(fr.bobfracsin * fr.xyspeed) * BOB_UP_F);
  if (bob > 6) bob = 6;
  v.z = f(v.z + bob);

  // add kick offset
  const kick = P_CurrentKickOrigin(ent, sys);
  v.x = f(v.x + kick.x);
  v.y = f(v.y + kick.y);
  v.z = f(v.z + kick.z);

  // absolutely bound offsets so the view can never be outside the player box
  ps.viewoffset = { x: clamp(v.x, -14, 14), y: clamp(v.y, -14, 14), z: clamp(v.z, -22, 30) };
}

/** SV_CalcGunOffset */
function calcGunOffset(ent: Entity, fr: Frame): void {
  const client = ent.client!;
  const ps = client.ps!;
  // ROGUE - heatbeam shouldn't bob so the beam looks right (the grapple's skip is not ported: it is not in the weapon list)
  const heatbeamFiring = client.inventory.currentWeapon === WeaponId.PlasmaBeam && client.weaponstate === WeaponStateEnum.WEAPON_FIRING;
  if (client.inventory.currentWeapon && !heatbeamFiring) {
    // gun angles from bobbing
    const sway = f(fr.xyspeed * fr.bobfracsin);
    const g = { x: f(sway * f(0.005)), y: f(sway * f(0.01)), z: f(sway * f(0.005)) };
    if (fr.bobcycle & 1) {
      g.z = -g.z;
      g.y = -g.y;
    }

    const old = client.oldviewangles ?? ZERO;
    const delta = [f(old.x - ps.viewangles.x), f(old.y - ps.viewangles.y), f(old.z - ps.viewangles.z)];
    const slow = (client.slow_view_angles ??= [0, 0, 0]);
    for (let i = 0; i < 3; i++) slow[i] = f(slow[i]! + delta[i]!);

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
      if (i === 2) gun[i] = f(gun[i]! + f(f(f(0.1) * d) * 0.5));
      else gun[i] = f(gun[i]! + f(f(f(0.2) * d) * 0.5));

      const reduction = delta[i] ? f(0.05) : f(0.15);
      if (d > 0) d = Math.max(0, f(d - f(FRAME_TIME_MS * reduction)));
      else if (d < 0) d = Math.min(0, f(d + f(FRAME_TIME_MS * reduction)));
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
  const model = ITEMLIST[itemOfWeapon(weapon)]?.vwep_model?.toLowerCase();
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
  // a float sum, as the C: 4.7e-8 + -2 rounds to -2 in a float, then truncates into the int8
  const viewheight = Math.fround((ent.client.ps?.viewoffset.z ?? 0) + ent.viewheight);
  const team = 0; // (coop teams every player; team play is not ported)
  const poi = ent.deadflag ? 1 : 0;
  ent.skin = (clientNum & 0xff) | ((vwep & 0xff) << 8) | ((viewheight & 0xff) << 16) | ((team & 0xf) << 24) | ((poi & 0xf) << 28);
}

/** P_FallingDamage: a landing hard enough kicks the view, and harder hurts. */
export function P_FallingDamage(ent: Entity, impactDelta: number, waterlevel: number, onLadder: boolean, sys: EntitySystem, origin: { x: number; y: number; z: number } = ent.origin): void {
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
    client.landmark_noise_time = Math.round((sys.timeSeconds + 0.1) * 1000) / 1000;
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
  // Paril: falling damage noises alert monsters
  if (ent.health) PlayerNoise(ent, origin, PNOISE_SELF, sys);
}

/**
 * 3.21's P_FallingDamage (p_view.c), run from ClientEndServerFrame on `client.oldvelocity` (what the
 * last frame ended with) and the velocity now, after the move, the pushes and the physics: a
 * landing is the speed lost since the last frame, and a fall that is cut short (a rising
 * velocity while still airborne) counts the old speed. None of the rerelease's extras (no
 * landmark free fall, no ladder or dead-player rules, no footstep restart, no monster noise).
 * dmflags are not in this port, so DF_NO_FALLING is only a deathmatch rule, as `!deathmatch` was.
 */
export function P_FallingDamage321(ent: Entity, sys: EntitySystem): void {
  const client = ent.client;
  if (!client) return;
  if (ent.modelindex !== MODELINDEX_PLAYER) return; // not in the player model
  if (ent.movetype === MoveType.Noclip) return;

  const old = client.oldvelocity ?? ZERO;
  let delta: number;
  if (old.z < 0 && ent.velocity.z > old.z && !ent.groundentity) {
    delta = old.z;
  } else {
    if (!ent.groundentity) return;
    delta = f(ent.velocity.z - old.z);
  }
  delta = f(f(delta * delta) * f(0.0001));

  // never take falling damage if completely underwater
  if (ent.waterlevel === WATER_UNDER) return;
  if (ent.waterlevel === WATER_WAIST) delta = f(delta * 0.25);
  if (ent.waterlevel === WATER_FEET) delta = f(delta * 0.5);

  if (delta < 1) return;
  if (delta < 15) {
    ent.event = EV_FOOTSTEP;
    return;
  }

  client.fall_value = Math.min(40, f(delta * 0.5));
  client.fall_time = later(sys.timeSeconds, FALL_TIME);

  if (delta > 30) {
    if (ent.health > 0) ent.event = delta >= 55 ? EV_FALLFAR : EV_FALL;
    ent.pain_debounce_time = sys.timeSeconds; // no normal pain sound
    const damage = Math.max(1, Math.trunc(f(f(delta - 30) / 2)));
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
        undefined,
        sys,
      );
    }
  } else {
    ent.event = EV_FALLSHORT;
  }
}

/** G_PowerUpExpiring: a powerup's shell blinks in its last three seconds. */
function powerUpExpiring(until: number, now: number): boolean {
  const left = toMs(until) - toMs(now);
  return left > 3000 || left % 1000 < 500;
}

/** G_SetClientEffects */
function setClientEffects(ent: Entity, sys: EntitySystem): void {
  const client = ent.client!;
  const now = sys.timeSeconds;
  ent.effects = 0;
  ent.renderfx &= RF_STAIR_STEP;
  ent.renderfx |= RF_IR_VISIBLE;
  ent.alpha = 1;

  if (ent.health <= 0 || (sys.level as { intermissiontime?: number } | undefined)?.intermissiontime) return;

  // (CTFSetPowerUpEffect outside CTF: the effect itself)
  if ((client.quad_time ?? 0) > now && powerUpExpiring(client.quad_time!, now)) ent.effects |= EF_QUAD;
  if ((client.double_time ?? 0) > now && powerUpExpiring(client.double_time!, now)) ent.effects |= EF_DOUBLE;
  if ((client.tracker_pain_time ?? 0) > now) ent.effects |= EF_TRACKERTRAIL;
  if ((client.invisible_time ?? 0) > now) {
    const fade = client.invisibility_fade_time ?? 0;
    if (fade <= now) ent.alpha = f(0.1);
    else ent.alpha = Math.min(1, Math.max(f(0.1), f(f(secondsF(toMs(fade) - toMs(now))) / INVISIBILITY_TIME)));
  }
  if ((client.invincible_time ?? 0) > now && powerUpExpiring(client.invincible_time!, now)) ent.effects |= EF_PENT;

  // show cheaters!!!
  if (ent.flags & EntityDamageFlags.GODMODE) {
    ent.effects |= EF_COLOR_SHELL;
    ent.renderfx |= RF_SHELL_RED | RF_SHELL_GREEN | RF_SHELL_BLUE;
  }
}

/** G_SetClientEvent: footsteps from the bob cycle, ladder steps from distance climbed. */
function setClientEvent(ent: Entity, fr: Frame, sys: EntitySystem): void {
  const client = ent.client!;
  if (ent.event) return;
  if (client.pm_flags & PmFlag.OnLadder) {
    const last = client.last_ladder_pos ?? ZERO;
    const d = Math.hypot(last.x - ent.origin.x, last.y - ent.origin.y, last.z - ent.origin.z);
    if (!sys.deathmatch && toMs(client.last_ladder_sound ?? 0) < toMs(sys.timeSeconds) && d > 48) {
      ent.event = EV_LADDER_STEP;
      client.last_ladder_pos = { ...ent.origin };
      client.last_ladder_sound = (toMs(sys.timeSeconds) + LADDER_SOUND_TIME_MS) / 1000;
    }
  } else if (ent.groundentity && fr.xyspeed > 225) {
    if (Math.trunc(f((client.bobtime ?? 0) + fr.bobmove)) !== fr.bobcycleRun) ent.event = EV_FOOTSTEP;
  }
}

/** P_RunMegaHealth: single player's mega health wears off a point a second, once five seconds have passed. */
export function P_RunMegaHealth(ent: Entity): void {
  const pers = ent.client!.pers as { megahealth_time?: number } | undefined;
  if (!pers?.megahealth_time) return;
  if (ent.health <= ent.max_health) {
    pers.megahealth_time = 0;
    return;
  }
  pers.megahealth_time = Math.round((pers.megahealth_time - FRAME_TIME_MS / 1000) * 1000) / 1000;
  if (pers.megahealth_time <= 0) {
    ent.health--;
    pers.megahealth_time = ent.health > ent.max_health ? 1 : 0;
  }
}

/** ClientEndServerFrame */
export function ClientEndServerFrame(ent: Entity, sys: EntitySystem): void {
  const client = ent.client;
  if (!client) return;
  const ps = viewState(client);

  // check goals
  G_PlayerNotifyGoal(ent, sys);

  // mega health
  P_RunMegaHealth(ent);

  // If the end of unit layout is displayed, don't give the player any normal movement attributes
  const level = sys.level as { intermissiontime?: number; intermission_eou?: boolean } | undefined;
  if (level?.intermissiontime) {
    if (level.intermission_eou || sys.deathmatch) {
      const blends = ps as { screen_blend?: number[]; damage_blend?: number[] };
      if (blends.screen_blend) blends.screen_blend[3] = 0;
      if (blends.damage_blend) blends.damage_blend[3] = 0;
      client.fov = 90;
      client.gunindex = 0;
    }
    G_SetStats(ent, sys);
    return;
  }

  const { forward, right, up } = angleVectorsF(client.v_angle ?? ZERO);
  const fr: Frame = { forward, right, up, xyspeed: 0, bobcycle: 0, bobcycleRun: 0, bobfracsin: 0, bobmove: bobmoves.get(sys) ?? 0 };

  // burn from lava, etc
  P_WorldEffects(ent, sys);

  // set model angles from view angles so other things in the world can tell which direction
  // you are looking
  const v = client.v_angle ?? ZERO;
  const pitch = v.x > 180 ? f(f(-360 + v.x) / 3) : f(v.x / 3);
  ent.angles = { x: pitch, y: v.y, z: 0 };
  // [Paril-KEX] cl_rollhack
  const roll = f(calcRoll(ent.velocity, fr) * 4);
  ent.angles = { ...ent.angles, z: roll ? -roll : 0 }; // (0, not -0, so a save's JSON reads back the same)

  // calculate speed and cycle to be used for all cyclic walking effects
  fr.xyspeed = f(Math.sqrt(f(f(ent.velocity.x * ent.velocity.x) + f(ent.velocity.y * ent.velocity.y))));
  if (fr.xyspeed < 5) {
    fr.bobmove = 0;
    client.bobtime = 0; // start at beginning of cycle again
  } else if (ent.groundentity) {
    // so bobbing only cycles when on ground
    if (fr.xyspeed > 210) fr.bobmove = f(FRAME_TIME_MS / 400);
    else if (fr.xyspeed > 100) fr.bobmove = f(FRAME_TIME_MS / 800);
    else fr.bobmove = f(FRAME_TIME_MS / 1600);
  }
  bobmoves.set(sys, fr.bobmove);
  client.bobtime = f((client.bobtime ?? 0) + fr.bobmove);
  let bobtime = client.bobtime;
  fr.bobcycleRun = Math.trunc(bobtime);
  if (client.pm_flags & PmFlag.Ducked && ent.groundentity) bobtime = f(bobtime * 4);
  fr.bobcycle = Math.trunc(bobtime);
  fr.bobfracsin = Math.abs(f(Math.sin(f(bobtime * f(Math.PI)))));

  // detect hitting the floor (3.21: here, from oldvelocity; the rerelease does it in ClientThink)
  if (sys.ruleset === 'v321') P_FallingDamage321(ent, sys);

  // apply all the damage taken this frame
  P_DamageFeedback(ent, forward, right, sys);

  // determine the view offsets
  calcViewOffset(ent, fr, sys);

  // determine the gun offsets
  calcGunOffset(ent, fr);

  // determine the full screen color blend; must be after viewoffset, so eye contents can be
  // accurately determined
  SV_CalcBlend(ent, sys);

  G_SetStats(ent, sys);

  setClientEvent(ent, fr, sys);
  setClientEffects(ent, sys);
  G_SetClientSound(ent, sys);

  setClientFrame(ent, fr, sys);

  client.oldvelocity = { ...ent.velocity };
  client.oldviewangles = { ...ps.viewangles };
  client.oldgroundentity = ent.groundentity;

  refreshScoreboard(ent, sys);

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

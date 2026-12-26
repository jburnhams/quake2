/**
 * func_door and func_button, ported from the rerelease g_func.cpp.
 *
 * A door with no targetname and no health opens when a player or monster walks into the
 * trigger field it spawns around its team (Think_SpawnDoorTrigger); one with a targetname
 * waits to be used; one with health must be shot. Doors that share a "team" key move
 * together and finish together (Think_CalcMoveSpeed). A button moves in when touched,
 * used or shot, fires its targets, and returns after "wait" seconds.
 *
 * func_door_rotating turns about an axis instead (AngleMove_Calc), func_water is a door that
 * moves water, and func_plat is the lift that waits at the bottom for a player to step on.
 *
 * Not yet ported here: func_door_secret (still in funcs.ts), area portals (visibility only),
 * and bmodel_anim.
 */
import { SpawnBadArea } from '../ai/badarea.js';
import { CONTENTS_SOLID, MASK_WATER, type Vec3 } from '@quake2ts/shared';
import { T_Damage, type Damageable } from '../combat/damage.js';
import { DamageFlags } from '../combat/damageFlags.js';
import { DamageMod } from '../combat/damageMods.js';
import { Entity, EntityFlags, MoveType, ServerFlags, Solid } from './entity.js';
import { EntityEffects } from './enums.js';
import { STATE_BOTTOM, STATE_DOWN, STATE_TOP, STATE_UP, angleMoveCalc, moveCalc, moveinfo } from './movers.js';
import { fadd, fscale } from '../fvec.js';
import { becomeExplosion1 } from './train.js';
import type { SpawnFunction, SpawnRegistry } from './spawn.js';
import type { EntitySystem } from './system.js';
import { roundMs, setMovedir } from './utils.js';
import { saveables, bound, saveable } from '../save/saveable.js';
import type { MoveInfo } from './entity.js';

export const SPAWNFLAG_DOOR_START_OPEN = 1;
export const SPAWNFLAG_DOOR_CRUSHER = 4;
export const SPAWNFLAG_DOOR_NOMONSTER = 8;
export const SPAWNFLAG_DOOR_ANIMATED = 16;
export const SPAWNFLAG_DOOR_TOGGLE = 32;
export const SPAWNFLAG_DOOR_ANIMATED_FAST = 64;
export const SPAWNFLAG_DOOR_REVERSE = 2;
export const SPAWNFLAG_DOOR_ROTATING_X_AXIS = 64;
export const SPAWNFLAG_DOOR_ROTATING_Y_AXIS = 128;
export const SPAWNFLAG_DOOR_ROTATING_INACTIVE = 0x10000;
export const SPAWNFLAG_DOOR_ROTATING_SAFE_OPEN = 0x20000;
export const SPAWNFLAG_WATER_SMART = 2;

const f = Math.fround;

const ZERO: Vec3 = { x: 0, y: 0, z: 0 };
// float, as the C
const add = fadd;
const scale = fscale;
const F = Math.fround;
/** abs_movedir . size - lip, in float. */
const moveDistance = (d: Vec3, s: Vec3, lip: number) =>
  F(F(F(F(Math.abs(d.x) * s.x) + F(Math.abs(d.y) * s.y)) + F(Math.abs(d.z) * s.z)) - lip);

/** The sounds a mover plays, by name (moveinfo keeps sound indexes in the original). */
interface MoverSounds {
  start?: string;
  middle?: string;
  end?: string;
}

/** G_SetMoveinfoSounds: a "noise_*" key overrides the default; "" or "0" means none. */
/** G_SetMoveinfoSounds: each sound is precached (G_GetMoveinfoSoundIndex), start, middle, end. */
function setMoveinfoSounds(ent: Entity, sys: EntitySystem, keys: Record<string, string>, start?: string, middle?: string, end?: string): void {
  const pick = (fallback: string | undefined, wanted: string | undefined) => {
    let name = wanted;
    if (wanted === undefined) name = fallback;
    else if (!wanted || wanted[0] === '0' || wanted[0] === ' ') name = undefined;
    if (name) sys.soundIndex(name);
    return name;
  };
  const s = pick(start, keys.noise_start);
  const m = pick(middle, keys.noise_middle);
  const e = pick(end, keys.noise_end);
  ent.mover_sounds = { start: s, middle: m, end: e };
}

const sounds = (ent: Entity): MoverSounds => ent.mover_sounds ?? {};
/** moveinfo.sound_middle as s.sound holds it: the looping sound while the mover moves. */
const middleSound = (ent: Entity, sys: EntitySystem): number => {
  const middle = sounds(ent).middle;
  return middle ? sys.soundIndex(middle) : 0;
};

/** CHAN_NO_PHS_ADD | CHAN_VOICE */
const MOVER_CHANNEL = 8 | 2;
const ATTN_STATIC = 3;

/** door_play_sound: from the middle of the team, unless that is inside a wall. */
function doorPlaySound(self: Entity, sound: string, sys: EntitySystem): void {
  if (!self.teammaster) {
    sys.sound(self, MOVER_CHANNEL, sound, 1, ATTN_STATIC, 0);
    return;
  }
  let p: Vec3 = ZERO;
  let c = 0;
  for (let t: Entity | null = self.teammaster; t; t = t.teamchain) {
    p = add(p, scale(add(t.absmin, t.absmax), 0.5));
    c++;
  }
  if (c === 1 || sys.pointcontents(scale(p, 1 / c)) & CONTENTS_SOLID) {
    sys.sound(self, MOVER_CHANNEL, sound, 1, ATTN_STATIC, 0);
    return;
  }
  sys.positionedSound(scale(p, 1 / c), self, MOVER_CHANNEL, sound, 1, ATTN_STATIC, 0);
}

/**
 * door_use_areaportals: open or close the area portals the door targets. G_UseTargets leaves a
 * door's area portals alone (it would toggle them), so the door sets them itself as it moves.
 */
export function doorUseAreaportals(self: Entity, open: boolean, sys: EntitySystem): void {
  if (!self.target) return;
  for (const t of sys.findByTargetName(self.target)) {
    if (t.classname.toLowerCase() === 'func_areaportal') sys.engine.setAreaPortalState?.((t as { style?: number }).style ?? 0, open);
  }
}

export function doorHitTop(self: Entity, sys: EntitySystem): void {
  const mi = moveinfo(self);
  if (!(self.flags & EntityFlags.TeamSlave)) {
    const end = sounds(self).end;
    if (end) doorPlaySound(self, end, sys);
  }
  self.sound = 0;
  mi.state = STATE_TOP;
  if (self.spawnflags & SPAWNFLAG_DOOR_TOGGLE) return;
  if ((mi.wait ?? 0) >= 0) {
    self.think = doorHitTop_think(sys);
    self.nextthink = sys.timeSeconds + (mi.wait ?? 0);
  }
  if (self.spawnflags & SPAWNFLAG_DOOR_START_OPEN) doorUseAreaportals(self, false, sys);
}

export function doorHitBottom(self: Entity, sys: EntitySystem): void {
  if (!(self.flags & EntityFlags.TeamSlave)) {
    const end = sounds(self).end;
    if (end) doorPlaySound(self, end, sys);
  }
  self.sound = 0;
  moveinfo(self).state = STATE_BOTTOM;
  if (!(self.spawnflags & SPAWNFLAG_DOOR_START_OPEN)) doorUseAreaportals(self, false, sys);
}

export function doorGoDown(self: Entity, sys: EntitySystem): void {
  const mi = moveinfo(self);
  if (!(self.flags & EntityFlags.TeamSlave)) {
    const start = sounds(self).start;
    if (start) doorPlaySound(self, start, sys);
  }
  self.sound = middleSound(self, sys);
  if (self.max_health) {
    self.takedamage = true;
    self.health = self.max_health;
  }
  mi.state = STATE_DOWN;
  if (self.classname === 'func_door' || self.classname === 'func_water' || self.classname === 'func_door_secret') {
    moveCalc(self, mi.start_origin!, doorHitBottomDone(sys), sys);
  } else if (self.classname === 'func_door_rotating') {
    angleMoveCalc(self, doorHitBottomDone(sys), sys);
  }
  if (self.spawnflags & SPAWNFLAG_DOOR_START_OPEN) doorUseAreaportals(self, true, sys);
}

export function doorGoUp(self: Entity, activator: Entity | null, sys: EntitySystem): void {
  const mi = moveinfo(self);
  if (mi.state === STATE_UP) return; // already going up
  if (mi.state === STATE_TOP) {
    // reset top wait time
    if ((mi.wait ?? 0) >= 0) self.nextthink = sys.timeSeconds + (mi.wait ?? 0);
    return;
  }
  if (!(self.flags & EntityFlags.TeamSlave)) {
    const start = sounds(self).start;
    if (start) doorPlaySound(self, start, sys);
  }
  self.sound = middleSound(self, sys);
  mi.state = STATE_UP;
  if (self.classname === 'func_door' || self.classname === 'func_water' || self.classname === 'func_door_secret') {
    moveCalc(self, mi.end_origin!, doorHitTopDone(sys), sys);
  } else if (self.classname === 'func_door_rotating') {
    angleMoveCalc(self, doorHitTopDone(sys), sys);
  }
  sys.useTargets(self, activator);
  if (!(self.spawnflags & SPAWNFLAG_DOOR_START_OPEN)) doorUseAreaportals(self, true, sys);
}

/** smart_water_go_up (rogue): rises toward the lowest living player, faster the further away. */
function smartWaterGoUp(self: Entity, sys: EntitySystem): void {
  const mi = moveinfo(self);
  if (mi.state === STATE_TOP) {
    // reset top wait time
    if ((mi.wait ?? 0) >= 0) self.nextthink = sys.timeSeconds + (mi.wait ?? 0);
    return;
  }
  if (self.health && self.absmax.z >= self.health) {
    self.velocity = { ...ZERO };
    self.nextthink = 0;
    mi.state = STATE_TOP;
    return;
  }
  if (!(self.flags & EntityFlags.TeamSlave)) {
    const start = sounds(self).start;
    if (start) sys.sound(self, MOVER_CHANNEL, start, 1, ATTN_STATIC, 0);
  }
  self.sound = middleSound(self, sys);

  // find the lowest player point
  let lowestPlayerPt = 999999;
  let lowestPlayer: Entity | null = null;
  for (let i = 1; i <= sys.maxClients; i++) {
    const ent = sys.entities[i];
    if (ent?.inUse && ent.health > 0 && ent.absmin.z < lowestPlayerPt) {
      lowestPlayerPt = ent.absmin.z;
      lowestPlayer = ent;
    }
  }
  if (!lowestPlayer) return;

  let distance = f(lowestPlayerPt - self.absmax.z);
  // for the calculations, make sure we intend to go up at least a little
  if (distance < self.accel) {
    distance = 100;
    mi.speed = 5;
  } else mi.speed = f(distance / self.accel);
  if (mi.speed < 5) mi.speed = 5;
  else if (mi.speed > self.speed) mi.speed = self.speed;

  mi.dir = { x: 0, y: 0, z: 1 };
  self.velocity = { x: 0, y: 0, z: mi.speed };
  mi.remaining_distance = distance;
  if (mi.state !== STATE_UP) {
    sys.useTargets(self, lowestPlayer);
    doorUseAreaportals(self, true, sys);
    mi.state = STATE_UP;
  }
  self.think = smartWaterGoUp_think(sys);
  self.nextthink = sys.timeSeconds + (sys.frameTimeSeconds || 0.025);
}

export function doorUse(self: Entity, _other: Entity | null, activator: Entity | null, sys: EntitySystem): void {
  if (self.flags & EntityFlags.TeamSlave) return;
  const mi = moveinfo(self);
  if (self.classname === 'func_door_rotating' && self.spawnflags & SPAWNFLAG_DOOR_ROTATING_SAFE_OPEN && (mi.state === STATE_BOTTOM || mi.state === STATE_DOWN)) {
    const dir = mi.dir;
    if (dir && (dir.x || dir.y || dir.z) && activator) {
      const d = { x: f(activator.origin.x - self.origin.x), y: f(activator.origin.y - self.origin.y), z: f(activator.origin.z - self.origin.z) };
      const len = Math.sqrt(d.x * d.x + d.y * d.y + d.z * d.z);
      const inv = len ? f(1 / len) : 0;
      mi.reversing = f(d.x * inv) * dir.x + f(d.y * inv) * dir.y + f(d.z * inv) * dir.z > 0;
    }
  }
  if (self.spawnflags & SPAWNFLAG_DOOR_TOGGLE && (mi.state === STATE_UP || mi.state === STATE_TOP)) {
    // trigger all paired doors
    for (let ent: Entity | null = self; ent; ent = ent.teamchain) {
      ent.message = undefined as unknown as string;
      ent.touch = undefined;
      doorGoDown(ent, sys);
    }
    return;
  }
  // PGM: smart water is different
  const center = { x: f(f(self.mins.x + self.maxs.x) * 0.5), y: f(f(self.mins.y + self.maxs.y) * 0.5), z: f(f(self.mins.z + self.maxs.z) * 0.5) };
  if (self.classname === 'func_water' && sys.pointcontents(center) & MASK_WATER && self.spawnflags & SPAWNFLAG_WATER_SMART) {
    self.message = undefined as unknown as string;
    self.touch = undefined;
    self.enemy = activator;
    smartWaterGoUp(self, sys);
    return;
  }
  // trigger all paired doors
  for (let ent: Entity | null = self; ent; ent = ent.teamchain) {
    ent.message = undefined as unknown as string;
    ent.touch = undefined;
    doorGoUp(ent, activator, sys);
  }
}

function touchDoorTrigger(self: Entity, other: Entity | null, sys: EntitySystem): void {
  if (!other || other.health <= 0) return;
  if (!(other.svflags & ServerFlags.Monster) && !other.client) return;
  const owner = self.owner;
  if (!owner) return;
  if (owner.spawnflags & SPAWNFLAG_DOOR_NOMONSTER && other.svflags & ServerFlags.Monster) return;
  if (sys.timeSeconds < self.touch_debounce_time) return;
  self.touch_debounce_time = sys.timeSeconds + 1;
  doorUse(owner, other, other, sys);
}

/** Think_CalcMoveSpeed: slows each team member so they all finish together. */
function calcMoveSpeed(self: Entity): void {
  if (self.flags & EntityFlags.TeamSlave) return; // only the team master does this
  // float32 throughout, as in C: a speed of 49.9999962 instead of 50 changes when a door arrives
  // (spawn keys such as "speed" 10.6 are parsed as doubles; C holds floats)
  for (let ent: Entity | null = self; ent; ent = ent.teamchain) {
    const m = moveinfo(ent);
    if (m.speed !== undefined) m.speed = f(m.speed);
    if (m.accel !== undefined) m.accel = f(m.accel);
    if (m.decel !== undefined) m.decel = f(m.decel);
  }
  let min = f(Math.abs(moveinfo(self).distance ?? 0));
  for (let ent = self.teamchain; ent; ent = ent.teamchain) {
    const dist = f(Math.abs(moveinfo(ent).distance ?? 0));
    if (dist < min) min = dist;
  }
  const time = f(min / (moveinfo(self).speed ?? 1));
  for (let ent: Entity | null = self; ent; ent = ent.teamchain) {
    const mi = moveinfo(ent);
    const newspeed = f(f(Math.abs(mi.distance ?? 0)) / time);
    const ratio = f(newspeed / (mi.speed ?? 1));
    if (mi.accel === mi.speed) mi.accel = newspeed;
    else mi.accel = f((mi.accel ?? 0) * ratio);
    if (mi.decel === mi.speed) mi.decel = newspeed;
    else mi.decel = f((mi.decel ?? 0) * ratio);
    mi.speed = newspeed;
  }
}

/** Think_SpawnDoorTrigger: a trigger round the whole team, 60 units wider each side. */
function spawnDoorTrigger(ent: Entity, sys: EntitySystem): void {
  if (ent.flags & EntityFlags.TeamSlave) return; // only the team leader spawns a trigger
  const mins = { ...ent.absmin };
  const maxs = { ...ent.absmax };
  for (let other = ent.teamchain; other; other = other.teamchain) {
    for (const p of [other.absmin, other.absmax]) {
      mins.x = Math.min(mins.x, p.x);
      mins.y = Math.min(mins.y, p.y);
      mins.z = Math.min(mins.z, p.z);
      maxs.x = Math.max(maxs.x, p.x);
      maxs.y = Math.max(maxs.y, p.y);
      maxs.z = Math.max(maxs.z, p.z);
    }
  }
  mins.x -= 60;
  mins.y -= 60;
  maxs.x += 60;
  maxs.y += 60;

  const other = sys.spawn();
  other.mins = mins;
  other.maxs = maxs;
  other.owner = ent;
  other.solid = Solid.Trigger;
  other.movetype = MoveType.None;
  other.touch = spawnDoorTrigger_touch(sys);
  sys.linkentity(other);

  calcMoveSpeed(ent);
}

function doorBlocked(self: Entity, other: Entity, sys: EntitySystem): void {
  const mi = moveinfo(self);
  if (!(other.svflags & ServerFlags.Monster) && !other.client) {
    // give it a chance to go away on its own terms (like gibs)
    crush(other, self, 100000, sys);
    // if it's still there, nuke it
    if (other.inUse && !other.freePending) becomeExplosion1(other, sys);
    return;
  }
  if (self.dmg && (sys.ruleset === 'v321' || !(sys.timeSeconds < self.touch_debounce_time))) {
    if (sys.ruleset !== 'v321') self.touch_debounce_time = Math.round((sys.timeSeconds + 0.1) * 1000) / 1000;
    crush(other, self, self.dmg, sys);
  }
  // [Paril-KEX] don't allow wait -1 doors to return
  if (self.spawnflags & SPAWNFLAG_DOOR_CRUSHER || self.wait === -1) return;
  // a door with a negative wait would never come back if blocked
  if ((mi.wait ?? 0) >= 0) {
    if (mi.state === STATE_DOWN) {
      for (let ent = self.teammaster; ent; ent = ent.teamchain) doorGoUp(ent, ent.activator, sys);
    } else {
      for (let ent = self.teammaster; ent; ent = ent.teamchain) doorGoDown(ent, sys);
    }
  }
}

function crush(targ: Entity, door: Entity, damage: number, sys: EntitySystem, mod = DamageMod.CRUSH): void {
  if (!targ.takedamage) return;
  T_Damage(
    targ as unknown as Damageable,
    door as unknown as Damageable,
    door as unknown as Damageable,
    ZERO,
    targ.origin,
    ZERO,
    damage,
    1,
    DamageFlags.NONE,
    mod,
    sys.timeSeconds,
    sys.multicast.bind(sys),
    undefined,
    sys.ruleset === 'v321' ? sys : undefined,
  );
}

function doorKilled(self: Entity, attacker: Entity | null, sys: EntitySystem): void {
  for (let ent = self.teammaster; ent; ent = ent.teamchain) {
    ent.health = ent.max_health;
    ent.takedamage = false;
  }
  if (self.teammaster) doorUse(self.teammaster, attacker, attacker, sys);
}

function doorTouch(self: Entity, other: Entity | null, sys: EntitySystem): void {
  if (!other?.client) return;
  if (sys.timeSeconds < self.touch_debounce_time) return;
  self.touch_debounce_time = sys.timeSeconds + 5;
  sys.engine.centerprintf?.(other, self.message ?? "");
  sys.sound(other, 0, 'misc/talk1.wav', 1, 1, 0);
}

const size = (ent: Entity): Vec3 => ({ x: ent.maxs.x - ent.mins.x, y: ent.maxs.y - ent.mins.y, z: ent.maxs.z - ent.mins.z });

export const SP_func_door: SpawnFunction = (ent, context) => {
  const sys = context.entities;
  const keys = context.keyValues ?? {};
  if (ent.sounds !== 1) setMoveinfoSounds(ent, sys, keys, 'doors/dr1_strt.wav', 'doors/dr1_mid.wav', 'doors/dr1_end.wav');
  else setMoveinfoSounds(ent, sys, keys);

  ent.movedir = setMovedir(ent.angles);
  ent.angles = { ...ZERO }; // G_SetMovedir clears the angles
  ent.movetype = MoveType.Push;
  ent.solid = Solid.Bsp;
  ent.svflags |= ServerFlags.Door;
  if (ent.model) sys.setModel(ent, ent.model);

  const mi = moveinfo(ent);
  mi.blocked = SP_func_door_blocked(sys);
  ent.use = SP_func_door_use(sys);

  if (!ent.speed) ent.speed = 100;
  if (sys.deathmatch) ent.speed *= 2;
  if (!ent.accel) ent.accel = ent.speed;
  if (!ent.decel) ent.decel = ent.speed;
  if (!ent.wait) ent.wait = 3;
  const lip = keys.lip !== undefined && Number(keys.lip) ? Number(keys.lip) : 8;
  if (!ent.dmg) ent.dmg = 2;

  // the second position
  ent.pos1 = { ...ent.origin };
  const s = size(ent);
  mi.distance = moveDistance(ent.movedir, s, lip);
  ent.pos2 = add(ent.pos1, scale(ent.movedir, mi.distance));

  // if it starts open, switch the positions
  if (ent.spawnflags & SPAWNFLAG_DOOR_START_OPEN) {
    ent.origin = { ...ent.pos2 };
    ent.pos2 = ent.pos1;
    ent.pos1 = { ...ent.origin };
  }

  mi.state = STATE_BOTTOM;

  if (ent.health) {
    ent.takedamage = true;
    ent.die = SP_func_door_die(sys);
    ent.max_health = ent.health;
  } else if (ent.targetname) {
    if (ent.message) {
      sys.soundIndex('misc/talk.wav');
      ent.touch = SP_func_door_touch(sys);
    }
    ent.flags |= EntityFlags.Locked;
  }

  mi.speed = ent.speed;
  mi.accel = ent.accel;
  mi.decel = ent.decel;
  mi.wait = ent.wait;
  mi.start_origin = { ...ent.pos1 };
  mi.start_angles = { ...ent.angles };
  mi.end_origin = { ...ent.pos2 };
  mi.end_angles = { ...ent.angles };

  if (ent.spawnflags & SPAWNFLAG_DOOR_ANIMATED) ent.effects |= EntityEffects.AnimAll;
  if (ent.spawnflags & SPAWNFLAG_DOOR_ANIMATED_FAST) ent.effects |= EntityEffects.AnimAllFast;

  // to simplify logic elsewhere, make non-teamed doors into a team of one
  if (!ent.team) ent.teammaster = ent;

  sys.linkentity(ent);

  ent.nextthink = sys.timeSeconds + (sys.frameTimeSeconds || 0.025);
  if (ent.spawnflags & SPAWNFLAG_DOOR_START_OPEN) {
    // Think_DoorActivateAreaPortal
    ent.think = SP_func_door_think(sys);
  } else if (ent.health || ent.targetname) {
    ent.think = SP_func_door_think2;
  } else {
    ent.think = SP_func_door_think3(sys);
  }
};

// ============================================================================
// func_button
// ============================================================================

function buttonDone(self: Entity): void {
  moveinfo(self).state = STATE_BOTTOM;
  self.effects &= ~EntityEffects.Anim23;
  self.effects |= EntityEffects.Anim01;
}

function buttonReturn(self: Entity, sys: EntitySystem): void {
  const mi = moveinfo(self);
  mi.state = STATE_DOWN;
  moveCalc(self, mi.start_origin!, buttonDone, sys);
  if (self.health) self.takedamage = true;
}

function buttonWait(self: Entity, sys: EntitySystem): void {
  const mi = moveinfo(self);
  mi.state = STATE_TOP;
  self.effects &= ~EntityEffects.Anim01;
  self.effects |= EntityEffects.Anim23;
  sys.useTargets(self, self.activator);
  if ((mi.wait ?? 0) >= 0) {
    self.nextthink = sys.timeSeconds + (mi.wait ?? 0);
    self.think = buttonWait_think(sys);
  }
}

export function buttonFire(self: Entity, sys: EntitySystem): void {
  const mi = moveinfo(self);
  if (mi.state === STATE_UP || mi.state === STATE_TOP) return;
  mi.state = STATE_UP;
  const start = sounds(self).start;
  if (start && !(self.flags & EntityFlags.TeamSlave)) sys.sound(self, MOVER_CHANNEL, start, 1, ATTN_STATIC, 0);
  moveCalc(self, mi.end_origin!, buttonWaitDone(sys), sys);
}

export const SP_func_button: SpawnFunction = (ent, context) => {
  const sys = context.entities;
  const keys = context.keyValues ?? {};
  ent.movedir = setMovedir(ent.angles);
  ent.angles = { ...ZERO }; // G_SetMovedir clears the angles
  ent.movetype = MoveType.Stop;
  ent.solid = Solid.Bsp;
  if (ent.model) sys.setModel(ent, ent.model);

  if (ent.sounds !== 1) setMoveinfoSounds(ent, sys, keys, 'switches/butn2.wav');
  else setMoveinfoSounds(ent, sys, keys);

  if (!ent.speed) ent.speed = 40;
  if (!ent.accel) ent.accel = ent.speed;
  if (!ent.decel) ent.decel = ent.speed;
  if (!ent.wait) ent.wait = 3;
  const lip = keys.lip !== undefined && Number(keys.lip) ? Number(keys.lip) : 4;

  ent.pos1 = { ...ent.origin };
  const s = size(ent);
  const dist = moveDistance(ent.movedir, s, lip);
  ent.pos2 = add(ent.pos1, scale(ent.movedir, dist));

  ent.use = SP_func_button_use(sys);
  ent.effects |= EntityEffects.Anim01;

  if (ent.health) {
    ent.max_health = ent.health;
    ent.die = SP_func_button_die(sys);
    ent.takedamage = true;
  } else if (!ent.targetname) {
    ent.touch = SP_func_button_touch(sys);
  }

  const mi = moveinfo(ent);
  mi.state = STATE_BOTTOM;
  mi.speed = ent.speed;
  mi.accel = ent.accel;
  mi.decel = ent.decel;
  mi.wait = ent.wait;
  mi.start_origin = { ...ent.pos1 };
  mi.start_angles = { ...ent.angles };
  mi.end_origin = { ...ent.pos2 };
  mi.end_angles = { ...ent.angles };

  sys.linkentity(ent);
};

// ============================================================================
// func_door_rotating
// ============================================================================

/** Door_Activate (rogue): an INACTIVE rotating door starts working when used. */
function doorActivate(self: Entity, sys: EntitySystem): void {
  self.use = undefined;
  if (self.health) {
    self.takedamage = true;
    self.die = doorActivate_die(sys);
    self.max_health = self.health;
  }
  self.think = self.health ? SP_func_door_rotating_think : SP_func_door_rotating_think2(sys);
  self.nextthink = sys.timeSeconds + (sys.frameTimeSeconds || 0.025);
}

const keyNumber = (keys: Record<string, string>, key: string): number => (keys[key] !== undefined ? Number(keys[key]) || 0 : 0);

export const SP_func_door_rotating: SpawnFunction = (ent, context) => {
  const sys = context.entities;
  const keys = context.keyValues ?? {};
  const mi = moveinfo(ent);
  if (ent.spawnflags & SPAWNFLAG_DOOR_ROTATING_SAFE_OPEN) mi.dir = setMovedir(ent.angles);
  ent.angles = { ...ZERO };

  // set the axis of rotation
  let axis: Vec3;
  if (ent.spawnflags & SPAWNFLAG_DOOR_ROTATING_X_AXIS) axis = { x: 0, y: 0, z: 1 };
  else if (ent.spawnflags & SPAWNFLAG_DOOR_ROTATING_Y_AXIS) axis = { x: 1, y: 0, z: 0 };
  else axis = { x: 0, y: 1, z: 0 }; // Z_AXIS
  // check for reverse rotation
  if (ent.spawnflags & SPAWNFLAG_DOOR_REVERSE) axis = { x: -axis.x, y: -axis.y, z: -axis.z };
  ent.movedir = axis;

  let distance = keyNumber(keys, 'distance');
  if (!distance) {
    context.warn?.(`${ent.classname}: no distance set`);
    distance = 90;
  }
  const along = (k: number): Vec3 => ({ x: f(ent.angles.x + f(axis.x * k)), y: f(ent.angles.y + f(axis.y * k)), z: f(ent.angles.z + f(axis.z * k)) });
  ent.pos1 = { ...ent.angles };
  ent.pos2 = along(distance);
  const pos3 = along(-distance);
  mi.distance = f(distance);

  ent.movetype = MoveType.Push;
  ent.solid = Solid.Bsp;
  ent.svflags |= ServerFlags.Door;
  if (ent.model) sys.setModel(ent, ent.model);

  mi.blocked = SP_func_door_rotating_blocked(sys);
  ent.use = SP_func_door_rotating_use(sys);

  if (!ent.speed) ent.speed = 100;
  if (!ent.accel) ent.accel = ent.speed;
  if (!ent.decel) ent.decel = ent.speed;
  if (!ent.wait) ent.wait = 3;
  if (!ent.dmg) ent.dmg = 2;

  if (ent.sounds !== 1) setMoveinfoSounds(ent, sys, keys, 'doors/dr1_strt.wav', 'doors/dr1_mid.wav', 'doors/dr1_end.wav');
  else setMoveinfoSounds(ent, sys, keys);

  // [Paril-KEX] for rhangar1 doors
  if (keys.attenuation === undefined) ent.attenuation = ATTN_STATIC;
  else if (ent.attenuation === -1) {
    ent.loop_attenuation = -1; // ATTN_LOOP_NONE
    ent.attenuation = 0; // ATTN_NONE
  } else ent.loop_attenuation = ent.attenuation;

  // if it starts open, switch the positions
  if (ent.spawnflags & SPAWNFLAG_DOOR_START_OPEN) {
    if (ent.spawnflags & SPAWNFLAG_DOOR_ROTATING_SAFE_OPEN) {
      ent.spawnflags &= ~SPAWNFLAG_DOOR_ROTATING_SAFE_OPEN;
      context.warn?.(`${ent.classname}: SAFE_OPEN is not compatible with START_OPEN`);
    }
    ent.angles = { ...ent.pos2 };
    ent.pos2 = ent.pos1;
    ent.pos1 = { ...ent.angles };
    ent.movedir = { x: -ent.movedir.x, y: -ent.movedir.y, z: -ent.movedir.z };
  }

  if (ent.health) {
    ent.takedamage = true;
    ent.die = SP_func_door_rotating_die(sys);
    ent.max_health = ent.health;
  }

  if (ent.targetname && ent.message) {
    sys.soundIndex('misc/talk.wav');
    ent.touch = SP_func_door_rotating_touch(sys);
  }

  mi.state = STATE_BOTTOM;
  mi.speed = ent.speed;
  mi.accel = ent.accel;
  mi.decel = ent.decel;
  mi.wait = ent.wait;
  mi.start_origin = { ...ent.origin };
  mi.start_angles = { ...ent.pos1 };
  mi.end_origin = { ...ent.origin };
  mi.end_angles = { ...ent.pos2 };
  mi.end_angles_reversed = pos3;

  if (ent.spawnflags & SPAWNFLAG_DOOR_ANIMATED) ent.effects |= EntityEffects.AnimAll;

  // to simplify logic elsewhere, make non-teamed doors into a team of one
  if (!ent.team) ent.teammaster = ent;

  sys.linkentity(ent);

  ent.nextthink = sys.timeSeconds + (sys.frameTimeSeconds || 0.025);
  if (ent.health || ent.targetname) ent.think = SP_func_door_rotating_think;
  else ent.think = SP_func_door_rotating_think2(sys);

  // PGM
  if (ent.spawnflags & SPAWNFLAG_DOOR_ROTATING_INACTIVE) {
    ent.takedamage = false;
    ent.die = undefined;
    ent.think = undefined;
    ent.nextthink = 0;
    ent.use = SP_func_door_rotating_use2(sys);
  }
};

// ============================================================================
// func_water
// ============================================================================

/** smart_water_blocked (rogue) */
function smartWaterBlocked(self: Entity, other: Entity, sys: EntitySystem): void {
  if (!(other.svflags & ServerFlags.Monster) && !other.client) {
    // give it a chance to go away on its own terms (like gibs)
    crush(other, self, 100000, sys, DamageMod.LAVA);
    // if it's still there, nuke it
    if (other.inUse && other.solid) becomeExplosion1(other, sys);
    return;
  }
  crush(other, self, 100, sys, DamageMod.LAVA);
}

export const SP_func_water: SpawnFunction = (self, context) => {
  const sys = context.entities;
  const keys = context.keyValues ?? {};
  self.movedir = setMovedir(self.angles);
  self.angles = { ...ZERO }; // G_SetMovedir clears the angles
  self.movetype = MoveType.Push;
  self.solid = Solid.Bsp;
  if (self.model) sys.setModel(self, self.model);

  if (self.sounds === 1 || self.sounds === 2) setMoveinfoSounds(self, sys, keys, 'world/mov_watr.wav', undefined, 'world/stp_watr.wav');
  else setMoveinfoSounds(self, sys, keys);

  self.attenuation = ATTN_STATIC;

  // calculate second position
  const mi = moveinfo(self);
  const lip = keyNumber(keys, 'lip');
  const s = size(self);
  self.pos1 = { ...self.origin };
  mi.distance = f(f(f(f(Math.abs(self.movedir.x) * s.x) + f(Math.abs(self.movedir.y) * s.y)) + f(Math.abs(self.movedir.z) * s.z)) - lip);
  self.pos2 = {
    x: f(self.pos1.x + f(self.movedir.x * mi.distance)),
    y: f(self.pos1.y + f(self.movedir.y * mi.distance)),
    z: f(self.pos1.z + f(self.movedir.z * mi.distance)),
  };

  // if it starts open, switch the positions
  if (self.spawnflags & SPAWNFLAG_DOOR_START_OPEN) {
    self.origin = { ...self.pos2 };
    self.pos2 = self.pos1;
    self.pos1 = { ...self.origin };
  }

  mi.start_origin = { ...self.pos1 };
  mi.start_angles = { ...self.angles };
  mi.end_origin = { ...self.pos2 };
  mi.end_angles = { ...self.angles };
  mi.state = STATE_BOTTOM;

  if (!self.speed) self.speed = 25;
  mi.accel = mi.decel = mi.speed = self.speed;

  // ROGUE: smart water
  if (self.spawnflags & SPAWNFLAG_WATER_SMART) {
    if (!self.accel) self.accel = 20;
    mi.blocked = SP_func_water_blocked(sys);
  }

  if (!self.wait) self.wait = -1;
  mi.wait = self.wait;

  self.use = SP_func_water_use(sys);

  if (self.wait === -1) self.spawnflags |= SPAWNFLAG_DOOR_TOGGLE;

  sys.linkentity(self);
};

// ============================================================================
// func_plat
// ============================================================================

export const SPAWNFLAG_PLAT_LOW_TRIGGER = 1;
export const SPAWNFLAG_PLAT_NO_MONSTER = 2;

/** plat2_spawn_danger_area (rogue): the bad area under a plat, 64 units tall. */
export function plat2SpawnDangerArea(ent: Entity, sys: EntitySystem): void {
  SpawnBadArea(ent.mins, { x: ent.maxs.x, y: ent.maxs.y, z: f(ent.mins.z + 64) }, 0, ent, sys);
}

/** plat2_kill_danger_area (rogue) */
export function plat2KillDangerArea(ent: Entity, sys: EntitySystem): void {
  sys.forEachEntity((t) => {
    if (t.classname === 'bad_area' && t.owner === ent) sys.free(t);
  });
}

function platPlay(ent: Entity, sound: string | undefined, sys: EntitySystem): void {
  if (!(ent.flags & EntityFlags.TeamSlave) && sound) sys.sound(ent, MOVER_CHANNEL, sound, 1, ATTN_STATIC, 0);
}

function platHitTop(ent: Entity, sys: EntitySystem): void {
  platPlay(ent, sounds(ent).end, sys);
  ent.sound = 0;
  moveinfo(ent).state = STATE_TOP;
  ent.think = platHitTop_think(sys);
  ent.nextthink = sys.timeSeconds + 3;
}

function platHitBottom(ent: Entity, sys: EntitySystem): void {
  platPlay(ent, sounds(ent).end, sys);
  ent.sound = 0;
  moveinfo(ent).state = STATE_BOTTOM;
  plat2KillDangerArea(ent, sys);
}

function platGoDown(ent: Entity, sys: EntitySystem): void {
  platPlay(ent, sounds(ent).start, sys);
  ent.sound = middleSound(ent, sys);
  const mi = moveinfo(ent);
  mi.state = STATE_DOWN;
  moveCalc(ent, mi.end_origin!, platHitBottomDone(sys), sys);
}

function platGoUp(ent: Entity, sys: EntitySystem): void {
  platPlay(ent, sounds(ent).start, sys);
  ent.sound = middleSound(ent, sys);
  const mi = moveinfo(ent);
  mi.state = STATE_UP;
  moveCalc(ent, mi.start_origin!, platHitTopDone(sys), sys);
  // 3.21 g_func.c has no danger area: the extra edict shifts every later G_Spawn
  if (sys.ruleset !== 'v321') plat2SpawnDangerArea(ent, sys);
}

function platBlocked(self: Entity, other: Entity, sys: EntitySystem): void {
  if (!(other.svflags & ServerFlags.Monster) && !other.client) {
    // give it a chance to go away on its own terms (like gibs)
    crush(other, self, 100000, sys);
    // if it's still there, nuke it
    if (other.inUse && other.solid) becomeExplosion1(other, sys);
    return;
  }
  // PGM: gib dead things
  if (other.health < 1) crush(other, self, 100, sys);
  crush(other, self, self.dmg, sys);
  // [Paril-KEX] killed the thing, so don't switch directions
  if (!other.inUse || !other.solid) return;
  const mi = moveinfo(self);
  if (mi.state === STATE_UP) platGoDown(self, sys);
  else if (mi.state === STATE_DOWN) platGoUp(self, sys);
}

function usePlat(ent: Entity, other: Entity | null, sys: EntitySystem): void {
  // ROGUE: if a monster is using us, then allow the activity when stopped
  if (other && other.svflags & ServerFlags.Monster && !(ent.spawnflags & SPAWNFLAG_PLAT_NO_MONSTER)) {
    const mi = moveinfo(ent);
    if (mi.state === STATE_TOP) platGoDown(ent, sys);
    else if (mi.state === STATE_BOTTOM) platGoUp(ent, sys);
    return;
  }
  if (ent.think) return; // already down
  platGoDown(ent, sys);
}

function touchPlatCenter(trigger: Entity, other: Entity | null, sys: EntitySystem): void {
  if (!other?.client) return;
  if (other.health <= 0) return;
  const ent = trigger.enemy; // now point at the plat, not the trigger
  if (!ent) return;
  const mi = moveinfo(ent);
  if (mi.state === STATE_BOTTOM) platGoUp(ent, sys);
  else if (mi.state === STATE_TOP) ent.nextthink = sys.timeSeconds + 1; // the player is still on the plat, so delay going down
}

/** plat_spawn_inside_trigger: the "start moving" trigger, on top of the plat at its bottom. */
function platSpawnInsideTrigger(ent: Entity, lip: number, sys: EntitySystem): Entity {
  const trigger = sys.spawn();
  trigger.touch = platSpawnInsideTrigger_touch(sys);
  trigger.movetype = MoveType.None;
  trigger.solid = Solid.Trigger;
  trigger.enemy = ent;

  const tmin = { x: f(ent.mins.x + 25), y: f(ent.mins.y + 25), z: ent.mins.z };
  const tmax = { x: f(ent.maxs.x - 25), y: f(ent.maxs.y - 25), z: f(ent.maxs.z + 8) };
  tmin.z = f(tmax.z - f(f(ent.pos1.z - ent.pos2.z) + lip));
  if (ent.spawnflags & SPAWNFLAG_PLAT_LOW_TRIGGER) tmax.z = f(tmin.z + 8);
  if (f(tmax.x - tmin.x) <= 0) {
    tmin.x = f(f(ent.mins.x + ent.maxs.x) * 0.5);
    tmax.x = f(tmin.x + 1);
  }
  if (f(tmax.y - tmin.y) <= 0) {
    tmin.y = f(f(ent.mins.y + ent.maxs.y) * 0.5);
    tmax.y = f(tmin.y + 1);
  }
  trigger.mins = tmin;
  trigger.maxs = tmax;
  sys.linkentity(trigger);
  return trigger;
}

export const SP_func_plat: SpawnFunction = (ent, context) => {
  const sys = context.entities;
  const keys = context.keyValues ?? {};
  ent.angles = { ...ZERO };
  ent.solid = Solid.Bsp;
  ent.movetype = MoveType.Push;
  if (ent.model) sys.setModel(ent, ent.model);

  const mi = moveinfo(ent);
  mi.blocked = SP_func_plat_blocked(sys);

  ent.speed = ent.speed ? f(ent.speed * f(0.1)) : 20;
  ent.accel = ent.accel ? f(ent.accel * f(0.1)) : 5;
  ent.decel = ent.decel ? f(ent.decel * f(0.1)) : 5;
  if (!ent.dmg) ent.dmg = 2;
  const lip = keyNumber(keys, 'lip') || 8;
  const height = keyNumber(keys, 'height');

  // pos1 is the top position, pos2 is the bottom
  ent.pos1 = { ...ent.origin };
  ent.pos2 = {
    ...ent.origin,
    z: height ? f(ent.origin.z - height) : f(ent.origin.z - f(f(ent.maxs.z - ent.mins.z) - lip)),
  };

  ent.use = SP_func_plat_use(sys);

  platSpawnInsideTrigger(ent, lip, sys); // the "start moving" trigger

  if (ent.targetname) {
    mi.state = STATE_UP;
  } else {
    ent.origin = { ...ent.pos2 };
    sys.linkentity(ent);
    mi.state = STATE_BOTTOM;
  }

  mi.speed = ent.speed;
  mi.accel = ent.accel;
  mi.decel = ent.decel;
  mi.wait = ent.wait;
  mi.start_origin = { ...ent.pos1 };
  mi.start_angles = { ...ent.angles };
  mi.end_origin = { ...ent.pos2 };
  mi.end_angles = { ...ent.angles };

  setMoveinfoSounds(ent, sys, keys, 'plats/pt1_strt.wav', 'plats/pt1_mid.wav', 'plats/pt1_end.wav');
};

// ============================================================================
// func_plat2 (rerelease rogue/g_rogue_func.cpp)
// ============================================================================

export const SPAWNFLAG_PLAT2_TOGGLE = 2;
export const SPAWNFLAG_PLAT2_TOP = 4;
export const SPAWNFLAG_PLAT2_START_ACTIVE = 8;
export const SPAWNFLAG_PLAT2_BOX_LIFT = 32;

const PLAT2_NONE = 0;
const PLAT2_CALLED = 1;
const PLAT2_WAITING = 2;
const PLAT2_MOVING = 4;

function plat2HitTop(ent: Entity, sys: EntitySystem): void {
  platPlay(ent, sounds(ent).end, sys);
  ent.sound = 0;
  moveinfo(ent).state = STATE_TOP;

  if (ent.plat2flags & PLAT2_CALLED) {
    ent.plat2flags = PLAT2_WAITING;
    if (!(ent.spawnflags & SPAWNFLAG_PLAT2_TOGGLE)) {
      ent.think = plat2HitTop_think(sys);
      ent.nextthink = roundMs(sys.timeSeconds + 5);
    }
    ent.last_move_time = roundMs(sys.timeSeconds - (sys.deathmatch ? 1 : 2));
  } else if (!(ent.spawnflags & SPAWNFLAG_PLAT2_TOP) && !(ent.spawnflags & SPAWNFLAG_PLAT2_TOGGLE)) {
    ent.plat2flags = PLAT2_NONE;
    ent.think = plat2HitTop_think(sys);
    ent.nextthink = roundMs(sys.timeSeconds + 2);
    ent.last_move_time = sys.timeSeconds;
  } else {
    ent.plat2flags = PLAT2_NONE;
    ent.last_move_time = sys.timeSeconds;
  }

  sys.useTargets(ent, ent);
}

function plat2HitBottom(ent: Entity, sys: EntitySystem): void {
  platPlay(ent, sounds(ent).end, sys);
  ent.sound = 0;
  moveinfo(ent).state = STATE_BOTTOM;

  if (ent.plat2flags & PLAT2_CALLED) {
    ent.plat2flags = PLAT2_WAITING;
    if (!(ent.spawnflags & SPAWNFLAG_PLAT2_TOGGLE)) {
      ent.think = plat2HitBottom_think(sys);
      ent.nextthink = roundMs(sys.timeSeconds + 5);
    }
    ent.last_move_time = roundMs(sys.timeSeconds - (sys.deathmatch ? 1 : 2));
  } else if ((ent.spawnflags & SPAWNFLAG_PLAT2_TOP) && !(ent.spawnflags & SPAWNFLAG_PLAT2_TOGGLE)) {
    ent.plat2flags = PLAT2_NONE;
    ent.think = plat2HitBottom_think(sys);
    ent.nextthink = roundMs(sys.timeSeconds + 2);
    ent.last_move_time = sys.timeSeconds;
  } else {
    ent.plat2flags = PLAT2_NONE;
    ent.last_move_time = sys.timeSeconds;
  }

  plat2KillDangerArea(ent, sys);
  sys.useTargets(ent, ent);
}

function plat2GoDown(ent: Entity, sys: EntitySystem): void {
  platPlay(ent, sounds(ent).start, sys);
  ent.sound = middleSound(ent, sys);
  const mi = moveinfo(ent);
  mi.state = STATE_DOWN;
  ent.plat2flags |= PLAT2_MOVING;
  moveCalc(ent, mi.end_origin!, plat2HitBottomDone(sys), sys);
}

function plat2GoUp(ent: Entity, sys: EntitySystem): void {
  platPlay(ent, sounds(ent).start, sys);
  ent.sound = middleSound(ent, sys);
  const mi = moveinfo(ent);
  mi.state = STATE_UP;
  ent.plat2flags |= PLAT2_MOVING;
  plat2SpawnDangerArea(ent, sys);
  moveCalc(ent, mi.start_origin!, plat2HitTopDone(sys), sys);
}

function plat2Operate(trigger: Entity, other: Entity | null, sys: EntitySystem): void {
  if (!other) return;
  const plat = trigger.enemy;
  if (!plat) return;

  if (plat.plat2flags & PLAT2_MOVING) return;
  if (roundMs(plat.last_move_time + 2) > sys.timeSeconds) return;

  const platCenter = f(f(trigger.absmin.z + trigger.absmax.z) * 0.5);
  const state = moveinfo(plat).state;
  let otherState: number;

  if (state === STATE_TOP) {
    otherState = STATE_TOP;
    if (plat.spawnflags & SPAWNFLAG_PLAT2_BOX_LIFT) {
      if (platCenter > other.origin.z) otherState = STATE_BOTTOM;
    } else if (trigger.absmax.z > other.origin.z) {
      otherState = STATE_BOTTOM;
    }
  } else {
    otherState = STATE_BOTTOM;
    if (other.origin.z > platCenter) otherState = STATE_TOP;
  }

  plat.plat2flags = PLAT2_MOVING;

  let pauseTime = sys.deathmatch ? 0.3 : 0.5;
  if (state !== otherState) {
    plat.plat2flags |= PLAT2_CALLED;
    pauseTime = 0.1;
  }

  plat.last_move_time = sys.timeSeconds;

  if (state === STATE_BOTTOM) {
    plat.think = plat2HitBottom_think(sys);
  } else {
    plat.think = plat2HitTop_think(sys);
  }
  plat.nextthink = roundMs(sys.timeSeconds + pauseTime);
}

function touchPlatCenter2(trigger: Entity, other: Entity | null, sys: EntitySystem): void {
  if (!other || other.health <= 0) return;
  if (!(other.svflags & ServerFlags.Monster) && !other.client) return;
  plat2Operate(trigger, other, sys);
}

function plat2Blocked(self: Entity, other: Entity, sys: EntitySystem): void {
  if (!(other.svflags & ServerFlags.Monster) && !other.client) {
    crush(other, self, 100000, sys);
    if (other.inUse && other.solid) becomeExplosion1(other, sys);
    return;
  }
  if (other.health < 1) crush(other, self, 100, sys);
  crush(other, self, self.dmg, sys);
  if (!other.inUse || !other.solid) return;
  const mi = moveinfo(self);
  if (mi.state === STATE_UP) plat2GoDown(self, sys);
  else if (mi.state === STATE_DOWN) plat2GoUp(self, sys);
}

function usePlat2(ent: Entity, activator: Entity | null, sys: EntitySystem): void {
  const state = moveinfo(ent).state ?? STATE_TOP;
  if (state > STATE_BOTTOM) return;
  const trigger = sys.find((e) => e.inUse && e.solid === Solid.Trigger && e.enemy === ent);
  if (trigger) plat2Operate(trigger, activator, sys);
}

function expandPlat2Trigger(trigger: Entity, sys: EntitySystem): void {
  trigger.maxs = { x: trigger.maxs.x + 10, y: trigger.maxs.y + 10, z: trigger.maxs.z };
  trigger.mins = { x: trigger.mins.x - 10, y: trigger.mins.y - 10, z: trigger.mins.z };
  sys.linkentity(trigger);
  trigger.touch = plat2_touch(sys);
}

function plat2Activate(ent: Entity, sys: EntitySystem): void {
  ent.use = SP_func_plat2_use(sys);
  const trigger = platSpawnInsideTrigger(ent, 0, sys);
  expandPlat2Trigger(trigger, sys);
  plat2GoDown(ent, sys);
}

export const SP_func_plat2: SpawnFunction = (ent, context) => {
  const sys = context.entities;
  const keys = context.keyValues ?? {};

  ent.angles = { ...ZERO };
  ent.solid = Solid.Bsp;
  ent.movetype = MoveType.Push;
  if (ent.model) sys.setModel(ent, ent.model);

  const mi = moveinfo(ent);
  mi.blocked = SP_func_plat2_blocked(sys);

  ent.speed = ent.speed ? f(ent.speed * f(0.1)) : 20;
  ent.accel = ent.accel ? f(ent.accel * f(0.1)) : 5;
  ent.decel = ent.decel ? f(ent.decel * f(0.1)) : 5;
  if (sys.deathmatch) {
    ent.speed = f(ent.speed * 2);
    ent.accel = f(ent.accel * 2);
    ent.decel = f(ent.decel * 2);
  }
  if (!ent.dmg) ent.dmg = 2;

  const lip = keyNumber(keys, 'lip') || ent.lip || 0;
  const height = keyNumber(keys, 'height') || ent.height || 0;

  ent.pos1 = { ...ent.origin };
  ent.pos2 = {
    ...ent.origin,
    z: height
      ? f(ent.origin.z - f(height - lip))
      : f(ent.origin.z - f(f(ent.maxs.z - ent.mins.z) - lip)),
  };

  mi.state = STATE_TOP;

  if (ent.targetname && !(ent.spawnflags & SPAWNFLAG_PLAT2_START_ACTIVE)) {
    ent.use = SP_func_plat2_activate(sys);
  } else {
    ent.use = SP_func_plat2_use(sys);
    const trigger = platSpawnInsideTrigger(ent, lip, sys);
    expandPlat2Trigger(trigger, sys);

    if (!(ent.spawnflags & SPAWNFLAG_PLAT2_TOP)) {
      ent.origin = { ...ent.pos2 };
      mi.state = STATE_BOTTOM;
    }
  }

  sys.linkentity(ent);

  mi.speed = ent.speed;
  mi.accel = ent.accel;
  mi.decel = ent.decel;
  mi.wait = ent.wait;
  mi.start_origin = { ...ent.pos1 };
  mi.start_angles = { ...ent.angles };
  mi.end_origin = { ...ent.pos2 };
  mi.end_angles = { ...ent.angles };

  setMoveinfoSounds(ent, sys, keys, 'plats/pt1_strt.wav', 'plats/pt1_mid.wav', 'plats/pt1_end.wav');
};

export function registerDoorSpawns(registry: SpawnRegistry): void {
  registry.register('func_door', SP_func_door);
  registry.register('func_button', SP_func_button);
  registry.register('func_door_rotating', SP_func_door_rotating);
  registry.register('func_water', SP_func_water);
  registry.register('func_plat', SP_func_plat);
  registry.register('func_plat2', SP_func_plat2);
}

// Callbacks entities hold, named so a save can restore them.
const doorHitTop_think = bound('entities/doors:doorHitTop_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e) => doorGoDown(e, sys));
const smartWaterGoUp_think = bound('entities/doors:smartWaterGoUp_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e) => smartWaterGoUp(e, sys));
const spawnDoorTrigger_touch = bound('entities/doors:spawnDoorTrigger_touch', (sys: EntitySystem): NonNullable<Entity['touch']> => (self, toucher) => touchDoorTrigger(self, toucher, sys));
const SP_func_door_blocked = bound('entities/doors:SP_func_door_blocked', (sys: EntitySystem): NonNullable<MoveInfo['blocked']> => (self, other) => doorBlocked(self, other, sys));
const SP_func_door_use = bound('entities/doors:SP_func_door_use', (sys: EntitySystem): NonNullable<Entity['use']> => (self, other, activator) => doorUse(self, other, activator ?? null, sys));
const SP_func_door_die = bound('entities/doors:SP_func_door_die', (sys: EntitySystem): NonNullable<Entity['die']> => (self, _inflictor, attacker) => doorKilled(self, attacker ?? null, sys));
const SP_func_door_touch = bound('entities/doors:SP_func_door_touch', (sys: EntitySystem): NonNullable<Entity['touch']> => (self, other) => doorTouch(self, other, sys));
const SP_func_door_think = bound('entities/doors:SP_func_door_think', (sys: EntitySystem): NonNullable<Entity['think']> => (self) => {
      doorUseAreaportals(self, true, sys);
      if (self.health || self.targetname) calcMoveSpeed(self);
      else spawnDoorTrigger(self, sys);
    });
const SP_func_door_think2 = saveable<NonNullable<Entity['think']>>('entities/doors:SP_func_door_think2', (self) => calcMoveSpeed(self));
const SP_func_door_think3 = bound('entities/doors:SP_func_door_think3', (sys: EntitySystem): NonNullable<Entity['think']> => (self) => spawnDoorTrigger(self, sys));
const buttonWait_think = bound('entities/doors:buttonWait_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e) => buttonReturn(e, sys));
const SP_func_button_use = bound('entities/doors:SP_func_button_use', (sys: EntitySystem): NonNullable<Entity['use']> => (self, _other, activator) => {
    self.activator = activator ?? null;
    buttonFire(self, sys);
  });
const SP_func_button_die = bound('entities/doors:SP_func_button_die', (sys: EntitySystem): NonNullable<Entity['die']> => (self, _inflictor, attacker) => {
      self.activator = attacker ?? null;
      self.health = self.max_health;
      self.takedamage = false;
      buttonFire(self, sys);
    });
const SP_func_button_touch = bound('entities/doors:SP_func_button_touch', (sys: EntitySystem): NonNullable<Entity['touch']> => (self, other) => {
      if (!other?.client || other.health <= 0) return;
      self.activator = other;
      buttonFire(self, sys);
    });
const doorActivate_die = bound('entities/doors:doorActivate_die', (sys: EntitySystem): NonNullable<Entity['die']> => (e, _inflictor, attacker) => doorKilled(e, attacker ?? null, sys));
const SP_func_door_rotating_blocked = bound('entities/doors:SP_func_door_rotating_blocked', (sys: EntitySystem): NonNullable<MoveInfo['blocked']> => (self, other) => doorBlocked(self, other, sys));
const SP_func_door_rotating_use = bound('entities/doors:SP_func_door_rotating_use', (sys: EntitySystem): NonNullable<Entity['use']> => (self, other, activator) => doorUse(self, other, activator ?? null, sys));
const SP_func_door_rotating_die = bound('entities/doors:SP_func_door_rotating_die', (sys: EntitySystem): NonNullable<Entity['die']> => (self, _inflictor, attacker) => doorKilled(self, attacker ?? null, sys));
const SP_func_door_rotating_touch = bound('entities/doors:SP_func_door_rotating_touch', (sys: EntitySystem): NonNullable<Entity['touch']> => (self, other) => doorTouch(self, other, sys));
const SP_func_door_rotating_think = saveable<NonNullable<Entity['think']>>('entities/doors:SP_func_door_rotating_think', (self) => calcMoveSpeed(self));
const SP_func_door_rotating_think2 = bound('entities/doors:SP_func_door_rotating_think2', (sys: EntitySystem): NonNullable<Entity['think']> => (self) => spawnDoorTrigger(self, sys));
const SP_func_door_rotating_use2 = bound('entities/doors:SP_func_door_rotating_use2', (sys: EntitySystem): NonNullable<Entity['use']> => (self) => doorActivate(self, sys));
const SP_func_water_blocked = bound('entities/doors:SP_func_water_blocked', (sys: EntitySystem): NonNullable<MoveInfo['blocked']> => (e, other) => smartWaterBlocked(e, other, sys));
const SP_func_water_use = bound('entities/doors:SP_func_water_use', (sys: EntitySystem): NonNullable<Entity['use']> => (e, other, activator) => doorUse(e, other, activator ?? null, sys));
const platHitTop_think = bound('entities/doors:platHitTop_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e) => platGoDown(e, sys));
const platSpawnInsideTrigger_touch = bound('entities/doors:platSpawnInsideTrigger_touch', (sys: EntitySystem): NonNullable<Entity['touch']> => (self, other) => touchPlatCenter(self, other, sys));
const SP_func_plat_blocked = bound('entities/doors:SP_func_plat_blocked', (sys: EntitySystem): NonNullable<MoveInfo['blocked']> => (self, other) => platBlocked(self, other, sys));
const SP_func_plat_use = bound('entities/doors:SP_func_plat_use', (sys: EntitySystem): NonNullable<Entity['use']> => (self, other) => usePlat(self, other ?? null, sys));
const plat2HitTop_think = bound('entities/doors:plat2HitTop_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e) => plat2GoDown(e, sys));
const plat2HitBottom_think = bound('entities/doors:plat2HitBottom_think', (sys: EntitySystem): NonNullable<Entity['think']> => (e) => plat2GoUp(e, sys));
const plat2_touch = bound('entities/doors:plat2_touch', (sys: EntitySystem): NonNullable<Entity['touch']> => (self, other) => touchPlatCenter2(self, other, sys));
const SP_func_plat2_blocked = bound('entities/doors:SP_func_plat2_blocked', (sys: EntitySystem): NonNullable<MoveInfo['blocked']> => (self, other) => plat2Blocked(self, other, sys));
const SP_func_plat2_use = bound('entities/doors:SP_func_plat2_use', (sys: EntitySystem): NonNullable<Entity['use']> => (self, _other, activator) => usePlat2(self, activator ?? null, sys));
const SP_func_plat2_activate = bound('entities/doors:SP_func_plat2_activate', (sys: EntitySystem): NonNullable<Entity['use']> => (self) => plat2Activate(self, sys));

saveables('entities/doors', { SP_func_door, buttonDone, SP_func_button, SP_func_door_rotating, SP_func_water, SP_func_plat, SP_func_plat2 });

// Thinks, named so a save can restore them.
const doorHitBottomDone = bound('entities/doors:doorHitBottomDone', (sys: EntitySystem) => (e: Entity) => doorHitBottom(e, sys));
const doorHitTopDone = bound('entities/doors:doorHitTopDone', (sys: EntitySystem) => (e: Entity) => doorHitTop(e, sys));
const buttonWaitDone = bound('entities/doors:buttonWaitDone', (sys: EntitySystem) => (e: Entity) => buttonWait(e, sys));
const platHitBottomDone = bound('entities/doors:platHitBottomDone', (sys: EntitySystem) => (e: Entity) => platHitBottom(e, sys));
const platHitTopDone = bound('entities/doors:platHitTopDone', (sys: EntitySystem) => (e: Entity) => platHitTop(e, sys));
const plat2HitBottomDone = bound('entities/doors:plat2HitBottomDone', (sys: EntitySystem) => (e: Entity) => plat2HitBottom(e, sys));
const plat2HitTopDone = bound('entities/doors:plat2HitTopDone', (sys: EntitySystem) => (e: Entity) => plat2HitTop(e, sys));

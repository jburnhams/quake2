/**
 * One usercmd from a way of playing (the policy), the route and what can be seen. Everything the
 * follower remembers is in FollowState, so it is checkpointed with the game.
 */
import { AmmoType, MASK_PLAYERSOLID, MASK_SHOT, WeaponId, type Vec3 } from '@quake2ts/shared';
import { DeadFlag, ServerFlags, Solid, type Entity } from '@quake2ts/game';
import { BUTTON_ATTACK, type BotSim } from '../sim/index.js';
import { STAND_MAXS, STAND_MINS } from '../map/index.js';
import type { Track, TrackLeg, TrackPoint } from './track.js';

export interface Policy {
  /** How many walk steps ahead to steer for, cutting corners where the way is clear. */
  readonly lookahead: number;
  /** Fire at monsters within this distance (0: run past). */
  readonly range: number;
  /** What the feet do while a monster is being fired at. */
  readonly stance: 'advance' | 'hold' | 'retreat' | 'circle';
  /** Sideways dodging on top of the stance, -1..1, swapping every `period` ticks. */
  readonly weave: number;
  readonly period: number;
  /** Jump every this many ticks (0: only where the route jumps). */
  readonly hop: number;
}

export const DEFAULT_POLICY: Policy = { lookahead: 4, range: 900, stance: 'advance', weave: 0, period: 30, hop: 0 };

export interface FollowState {
  /** The last track point reached. */
  index: number;
  /** The leg being worked on; equal to the number of legs once all are done. */
  leg: number;
  /** usercmds spent at the end of an optional leg without it being done */
  waited: number;
}

/** How long an optional leg is tried at its end: a fight takes a while, a pickup does not. */
const patience = (leg: TrackLeg) => (leg.action === 'kill' ? 400 : 60);

/** The monster a kill leg is after, while it lives. */
function quarry(sim: BotSim, leg: TrackLeg): Entity | undefined {
  let found: Entity | undefined;
  sim.host.map.game.entities.forEachEntity((e) => {
    if (e.index === leg.gameIndex && e.inUse && e.classname === leg.classname && e.deadflag === DeadFlag.Alive && e.health > 0) found = e;
  });
  return found;
}

/** Finds the game's monster for every kill leg; call before the first usercmd, while they stand where the map puts them. */
export function bindTargets(sim: BotSim, track: Track): Track {
  const legs = track.legs.map((leg) => {
    if (leg.action !== 'kill') return leg;
    let best: number | undefined;
    let distance = Infinity;
    sim.host.map.game.entities.forEachEntity((e) => {
      // near in plan (they drop from where the map puts them); the nearest in all, so two floors are told apart
      if (!e.inUse || e.classname !== leg.classname || Math.hypot(e.origin.x - leg.target[0], e.origin.y - leg.target[1]) >= 64) return;
      const d = Math.hypot(e.origin.x - leg.target[0], e.origin.y - leg.target[1], e.origin.z - leg.target[2]);
      if (d < distance) [best, distance] = [e.index, d];
    });
    return { ...leg, gameIndex: best };
  });
  return { ...track, legs };
}

const BLASTER_SPEED = 1000;

// best first; [weapon, its ammo, what one shot takes, console name]
const WEAPONS: readonly [WeaponId, AmmoType | null, number, string][] = [
  [WeaponId.SuperShotgun, AmmoType.Shells, 2, 'super shotgun'],
  [WeaponId.Chaingun, AmmoType.Bullets, 1, 'chaingun'],
  [WeaponId.Machinegun, AmmoType.Bullets, 1, 'machinegun'],
  [WeaponId.Shotgun, AmmoType.Shells, 1, 'shotgun'],
  [WeaponId.Blaster, null, 0, 'blaster'],
];

/** The nearest monster that can be shot from here. */
export function visibleTarget(sim: BotSim, range: number): { entity: Entity; distance: number } | undefined {
  const { host } = sim;
  const { game } = host.map;
  const player = host.player!;
  const eye = { x: player.origin.x, y: player.origin.y, z: player.origin.z + player.viewheight };
  const near: { entity: Entity; distance: number }[] = [];
  game.entities.forEachEntity((e) => {
    if (!e.inUse || !(e.svflags & ServerFlags.Monster) || e.deadflag !== DeadFlag.Alive || e.health <= 0 || e.solid === Solid.Not) return;
    const distance = Math.hypot(e.origin.x - eye.x, e.origin.y - eye.y, e.origin.z - eye.z);
    if (distance <= range) near.push({ entity: e, distance });
  });
  near.sort((a, b) => a.distance - b.distance);
  return near.find(({ entity }) => {
    const t = game.trace(eye, null, null, centre(entity), player, MASK_SHOT);
    return t.ent === entity || t.fraction === 1;
  });
}

const centre = (e: Entity): Vec3 => ({ x: e.origin.x, y: e.origin.y, z: e.origin.z + (e.mins.z + e.maxs.z) / 2 });

function clearWalk(sim: BotSim, from: Vec3, to: readonly [number, number, number]): boolean {
  const { game } = sim.host.map;
  // raised a step, so kerbs and stairs do not count as walls
  const t = game.trace({ x: from.x, y: from.y, z: from.z + 18 }, STAND_MINS, STAND_MAXS, { x: to[0], y: to[1], z: to[2] + 18 }, sim.host.player!, MASK_PLAYERSOLID);
  if (t.fraction < 1 || t.startsolid) return false;
  // and there is floor under the middle of the way
  const mid = { x: (from.x + to[0]) / 2, y: (from.y + to[1]) / 2, z: Math.max(from.z, to[2]) + 18 };
  const down = game.trace(mid, STAND_MINS, STAND_MAXS, { ...mid, z: Math.min(from.z, to[2]) - 24 }, sim.host.player!, MASK_PLAYERSOLID);
  return down.fraction < 1;
}

/** Advances the follow state to where the player is, and finishes legs whose thing is done. */
export function updateFollow(sim: BotSim, track: Track, state: FollowState): void {
  const p = sim.host.player!.origin;
  const { points, legs } = track;
  const limit = () => (state.leg < legs.length ? legs[state.leg]!.end : points.length - 1);
  // the furthest of the next few points the player stands at
  for (let j = Math.min(limit(), state.index + 6); j > state.index; j--) {
    const [x, y, z] = points[j]!.position;
    if (Math.hypot(x - p.x, y - p.y) < 24 && Math.abs(z - p.z) < 40) {
      state.index = j;
      break;
    }
  }
  const leg = legs[state.leg];
  if (leg && state.index >= leg.end && (legDone(sim, leg) || (leg.optional && state.waited > patience(leg)))) {
    state.leg++;
    state.waited = 0;
  }
}

/**
 * Whether the thing at the end of a leg is done: a button has left its rest, an item is gone, a
 * trigger is gone or the player has set it off (being inside is not enough: it may want the player
 * facing its way, or not be switched on yet). A monster is done once dead. The level ending
 * does all. searchRoute refuses routes with legs that shoot.
 */
export function legDone(sim: BotSim, leg: TrackLeg): boolean {
  const { game } = sim.host.map;
  if (game.entities.level.intermissiontime) return true;
  if (leg.action === 'shoot') return false;
  if (leg.action === 'kill') return !quarry(sim, leg);
  const [x, y, z] = leg.target;
  let found: Entity | undefined;
  game.entities.forEachEntity((e) => {
    if (!e.inUse || e.classname !== leg.classname) return;
    // a taken item stays, hidden
    if (leg.action === 'pickup' && e.solid === Solid.Not) return;
    // by model for a brush entity; an item lands below where the map puts it
    if (leg.model ? e.model === leg.model : Math.hypot(e.origin.x - x, e.origin.y - y) < 48 && Math.abs(e.origin.z - z) < 160) found = e;
  });
  if (!found) return true;
  if (leg.action === 'pickup') return false;
  if (leg.classname === 'func_button') {
    const { origin, pos1 } = found;
    return origin.x !== pos1.x || origin.y !== pos1.y || origin.z !== pos1.z;
  }
  return found.activator === sim.host.player;
}

/** Units along the track: the last point reached, and on towards the next. */
export function progress(sim: BotSim, track: Track, state: FollowState): number {
  const a = track.points[state.index]!;
  const b = track.points[state.index + 1];
  let extra = 0;
  if (b) {
    const p = sim.host.player!.origin;
    const along = [p.x, p.y, p.z].map((v, k) => [v - a.position[k]!, b.position[k]! - a.position[k]!] as const);
    const dot = along.reduce((s, [u, v]) => s + u * v, 0);
    const len = along.reduce((s, [, v]) => s + v * v, 0);
    if (len) extra = Math.max(0, Math.min(1, dot / len)) * (b.length - a.length);
  }
  // a finished leg counts even where its point was reached before
  return a.length + extra + state.leg * 200;
}

/** Sends one usercmd. */
export function act(sim: BotSim, track: Track, state: FollowState, policy: Policy): void {
  updateFollow(sim, track, state);
  const player = sim.host.player!;
  const origin = player.origin;
  const { points, legs } = track;
  const leg = legs[state.leg];
  const end = leg ? leg.end : points.length - 1;
  let goal: Omit<TrackPoint, 'length'> = points[Math.min(end, state.index + 1)]!;
  let target: readonly [number, number, number] = goal.position;
  let hunted: Entity | undefined;
  if (leg && state.index >= leg.end) {
    if (leg.optional) state.waited++;
    hunted = leg.action === 'kill' ? quarry(sim, leg) : undefined;
    target = hunted ? [hunted.origin.x, hunted.origin.y, hunted.origin.z] : leg.target;
  } else if (goal.kind === 'walk') {
    // off the line (a fight, a fall): back to the nearest point that can be walked to. A next step
    // close by is taken as the graph proved it, though a straight trace may clip its kerb.
    const off = Math.hypot(goal.position[0] - origin.x, goal.position[1] - origin.y) > 80;
    if (off && !clearWalk(sim, origin, goal.position)) {
      let best = Infinity;
      for (let j = Math.max(0, state.index - 8); j <= Math.min(end, state.index + 8); j++) {
        const q = points[j]!.position;
        const d = Math.hypot(q[0] - origin.x, q[1] - origin.y, q[2] - origin.z);
        if (d > 24 && d - j < best && clearWalk(sim, origin, q)) [best, target] = [d - j, q];
      }
      // fallen or led right away from it: find a way back over the level
      if (best === Infinity) {
        const step = track.toward?.([origin.x, origin.y, origin.z], goal.position);
        if (step) [goal, target] = [step, step.position];
      }
    } else {
      for (let j = state.index + 2; j <= Math.min(end, state.index + policy.lookahead); j++) {
        const next = points[j]!;
        if (next.kind !== 'walk' || next.crouched || !clearWalk(sim, origin, next.position)) break;
        target = next.position;
        goal = next;
      }
    }
  }

  // a monster that cannot be seen or walked straight to: go round to where it is
  if (hunted && !clearWalk(sim, origin, target) && !visibleTarget(sim, 2000)) {
    const step = track.toward?.([origin.x, origin.y, origin.z], target);
    if (step) [goal, target, hunted] = [step, step.position, undefined];
  }

  const dx = target[0] - origin.x;
  const dy = target[1] - origin.y;
  const distance = Math.hypot(dx, dy);
  const heading = (Math.atan2(dy, dx) * 180) / Math.PI;
  // a lift's far end is straight above or below: stand and ride
  let speed = goal.kind === 'lift' ? (distance > 12 ? Math.min(1, distance / 64) : 0) : distance > 2 ? 1 : 0;
  let moveYaw = heading;
  let yaw = heading;
  let pitch = 0;
  let buttons = 0;
  let side = 0;
  const commands: string[] = [];

  // after a particular monster: stand unless it can be walked to, and shoot whatever the policy
  if (hunted && !clearWalk(sim, origin, target)) speed = 0;
  const range = hunted ? Math.max(policy.range, 2000) : policy.range;
  const seen = range ? visibleTarget(sim, range) : undefined;
  const tick = sim.ticks;
  if (seen) {
    const inventory = player.client!.inventory;
    const eyeZ = origin.z + player.viewheight;
    // a blaster bolt takes time to arrive, a bullet none
    const lead = inventory.currentWeapon === WeaponId.Blaster ? seen.distance / BLASTER_SPEED : 0;
    const c = centre(seen.entity);
    const v = seen.entity.velocity;
    const at = { x: c.x + v.x * lead, y: c.y + v.y * lead, z: c.z + v.z * lead };
    yaw = (Math.atan2(at.y - origin.y, at.x - origin.x) * 180) / Math.PI;
    pitch = (-Math.atan2(at.z - eyeZ, Math.hypot(at.x - origin.x, at.y - origin.y)) * 180) / Math.PI;
    buttons = BUTTON_ATTACK;
    // riding and jumping go on whatever is shooting
    if (goal.kind === 'walk' || goal.kind === 'drop') {
      if (policy.stance === 'hold') speed = 0;
      else if (policy.stance === 'retreat') [speed, moveYaw] = [1, yaw + 180];
      else if (policy.stance === 'circle') [speed, moveYaw] = [1, yaw + (Math.floor(tick / policy.period) % 2 ? 90 : -90)];
    }
    const best = WEAPONS.find(([id, ammo, needs]) => inventory.ownedWeapons.has(id) && (ammo === null || (inventory.ammo.counts[ammo] ?? 0) >= needs));
    // asked now and then, as a request stands while the old weapon is put away
    if (best && best[0] !== inventory.currentWeapon && tick % 40 === 0) commands.push(`use ${best[3]}`);
  }
  if (policy.weave && (goal.kind === 'walk' || goal.kind === 'drop')) side = policy.weave * (Math.floor(tick / policy.period) % 2 ? 1 : -1);

  const relative = ((moveYaw - yaw) * Math.PI) / 180;
  const jump = goal.kind === 'jump' ? player.groundentity && tick % 4 < 2 : policy.hop && tick % policy.hop < 2 && goal.kind === 'walk';
  // ladders and water are left by the jump and crouch keys; a swimmer with neither sinks
  const dz = target[2] - origin.z;
  const climb = goal.kind === 'ladder' || goal.kind === 'swim' ? (dz > 8 ? 300 : dz < -8 ? -300 : 10) : undefined;
  sim.step(
    {
      angles: sim.look(pitch, yaw),
      forwardmove: 400 * speed * Math.cos(relative),
      // right is negative yaw
      sidemove: -400 * speed * Math.sin(relative) + 400 * side,
      upmove: climb ?? (jump ? 300 : goal.crouched ? -300 : 0),
      buttons,
    },
    commands,
  );
}

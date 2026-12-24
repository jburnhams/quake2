/**
 * Smarter monsters: an option of this port, not id's, and off unless a game asks for it
 * (GameCreateOptions.smartMonsters). With it on:
 *
 * - a monster that loses the player finds a way through the level to where it last had word of them,
 *   where id's gives up at the first corner it cannot bump round;
 * - finding them gone, it searches round that place, and only gives up after a minute without word;
 * - it goes on listening while it hunts: a shot, a jump or a ricochet it could hear is fresh word;
 * - it can smell: a player leaves a scent that fades, which a monster crossing it follows, and one
 *   close by is smelled in a rough direction, one of eight, not as a place;
 * - a monster that spots a player calls the idle monsters near it.
 *
 * It does not cheat: a monster knows where a player is only by seeing them, hearing them,
 * smelling them, being hurt by them or being called.
 *
 * Where the host has the level's movement map (navGraph.ts) a monster of human size finds its way
 * over that, dropping and jumping as far as it is able. Otherwise the way is found by A* over floor
 * squares tested with the monster's own box, only as far as the search looks, which suits any map
 * but stays on one floor's steps. Neither draws random numbers.
 */
import { NAV_WALK, type NavStep } from './navGraph.js';
import { factor, leapOf, sensesOf } from './traits.js';
import { CONTENTS_MONSTERCLIP, CONTENTS_SOLID, CONTENTS_WINDOW, type Vec3 } from '@quake2ts/shared';
import { DeadFlag, EntityFlags, ServerFlags, type Entity } from '../entities/entity.js';
import type { EntitySystem } from '../entities/system.js';

/** The side of a floor square, and the most a walking monster steps up or down. */
const CELL = 32;
const STEP = 18;
/** Squares a single search may open; past it the monster heads for the closest one it reached. */
const MAX_EXPANSIONS = 3000;
const REPLAN_SECONDS = 1;
/** How far a monster's call carries. */
export const ALERT_RADIUS = 768;

const WALLS = CONTENTS_SOLID | CONTENTS_WINDOW | CONTENTS_MONSTERCLIP;
const NEIGHBOURS = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [1, 1],
  [1, -1],
  [-1, 1],
  [-1, -1],
] as const;

interface Node {
  readonly ix: number;
  readonly iy: number;
  readonly z: number;
  cost: number;
  estimate: number;
  from: Node | null;
  done: boolean;
}

/** A monster's way, kept between frames; a loaded game finds it again. */
interface Route {
  points: Vec3[];
  /** how each point is stepped to, on a way over the movement map */
  steps?: NavStep[];
  /** the node the way starts from */
  from?: number;
  next: number;
  until: number;
}
const routes = new WeakMap<Entity, Route>();

/** A leap being made, to learn whether it landed, and those that did not. */
const leaping = new WeakMap<Entity, { key: string; at: Vec3; vx: number; vy: number; until: number }>();
const failed = new WeakMap<Entity, Set<string>>();

/** A way over the level's movement map, for a body the map was made for (the player's width). */
function mapRoute(self: Entity, goal: Vec3, sys: EntitySystem): Omit<Route, 'until'> | null {
  const graph = sys.navGraph;
  if (!graph || self.maxs.x > 16) return null;
  const from = graph.nearest(self.origin);
  const to = graph.nearest(goal);
  if (from === undefined || to === undefined) return null;
  const limit = 6000 * factor(self.monsterinfo.traits?.reasoning, 0.1, 2);
  const steps = graph.route(from, to, leapOf(self), limit, failed.get(self));
  return steps.length ? { points: steps.map((s) => s.at), steps, from, next: 0 } : null;
}

/**
 * While a leap is in the air, keeps it going forward: a ledge caught on the way up stops a body
 * dead, and it would drop back where it started.
 */
export function carryLeap(self: Entity, now: number): void {
  const jump = leaping.get(self);
  // over when it is due down, or dead: later knocks into the air are their own
  if (jump && (now > jump.until || self.health <= 0)) leaping.delete(self);
  else if (jump) self.velocity = { x: jump.vx, y: jump.vy, z: self.velocity.z };
}

/** Throws the monster from where it stands to `to`, rising `clear` above the higher end. */
function leap(self: Entity, to: Vec3, clear: number, sys: EntitySystem): void {
  const gravity = sys.levelGravity || 800;
  // map nodes are a player's origin, which stands as high off the floor as a monster's
  const rise = to.z - self.origin.z;
  const apex = Math.max(0, rise) + clear;
  const up = Math.sqrt(2 * gravity * apex);
  const time = up / gravity + Math.sqrt((2 * Math.max(1, apex - rise)) / gravity);
  self.velocity = { x: (to.x - self.origin.x) / time, y: (to.y - self.origin.y) / time, z: up };
  self.origin = { x: self.origin.x, y: self.origin.y, z: self.origin.z + 1 };
  self.groundentity = null;
  self.angles = { ...self.angles, y: (Math.atan2(to.y - self.origin.y, to.x - self.origin.x) * 180) / Math.PI };
  self.ideal_yaw = self.angles.y;
  self.monsterinfo.jump_time = sys.timeSeconds + time + 0.5;
  sys.linkentity(self);
}

/** The squares already tested, by box size: a floor height, or null where the box cannot go. The level stands still. */
const tested = new WeakMap<EntitySystem, Map<string, number | null>>();

/** The floor height one square over from `from`, or null. Doors are walked through: they open. */
function stepTo(self: Entity, sys: EntitySystem, from: Vec3, x: number, y: number): number | null {
  let known = tested.get(sys);
  if (!known) tested.set(sys, (known = new Map()));
  const k = `${self.maxs.x},${self.maxs.z}|${from.x},${from.y},${Math.round(from.z / 4)}>${x},${y}`;
  let z = known.get(k);
  if (z === undefined) known.set(k, (z = probe(self, sys, from, x, y)));
  return z;
}

function probe(self: Entity, sys: EntitySystem, from: Vec3, x: number, y: number): number | null {
  const lifted = { x: from.x, y: from.y, z: from.z + STEP };
  const across = sys.trace(lifted, self.mins, self.maxs, { x, y, z: lifted.z }, self, WALLS);
  if (across.startsolid || (across.fraction < 1 && !across.ent?.classname.startsWith('func_door'))) return null;
  const down = sys.trace({ x, y, z: lifted.z }, self.mins, self.maxs, { x, y, z: from.z - STEP }, self, WALLS);
  // no floor within a step: a drop a monster would not walk off
  if (down.fraction === 1 || down.startsolid) return null;
  return down.endpos.z;
}

/** Points to walk from `self` to (or as near as the search gets to) `goal`, nearest first. */
export function findPath(self: Entity, goal: Vec3, sys: EntitySystem): Vec3[] {
  const estimate = (x: number, y: number, z: number) => Math.hypot(goal.x - x, goal.y - y, goal.z - z);
  const sx = Math.round(self.origin.x / CELL);
  const sy = Math.round(self.origin.y / CELL);
  const start: Node = { ix: sx, iy: sy, z: self.origin.z, cost: 0, estimate: estimate(self.origin.x, self.origin.y, self.origin.z), from: null, done: false };
  const at = (n: { ix: number; iy: number; z: number }): Vec3 => ({ x: n.ix * CELL, y: n.iy * CELL, z: n.z });
  const key = (ix: number, iy: number, z: number) => `${ix},${iy},${Math.round(z / (STEP * 2))}`;
  const nodes = new Map<string, Node>([[key(sx, sy, start.z), start]]);
  const open: Node[] = [start];
  const total = (n: Node) => n.cost + n.estimate;
  const push = (n: Node) => {
    let i = open.push(n) - 1;
    for (let up = (i - 1) >> 1; i > 0 && total(open[up]!) > total(n); i = up, up = (i - 1) >> 1) open[i] = open[up]!;
    open[i] = n;
  };
  const pop = (): Node => {
    const top = open[0]!;
    const last = open.pop()!;
    if (open.length) {
      let i = 0;
      for (;;) {
        let child = i * 2 + 1;
        if (child >= open.length) break;
        if (child + 1 < open.length && total(open[child + 1]!) < total(open[child]!)) child++;
        if (total(open[child]!) >= total(last)) break;
        open[i] = open[child]!;
        i = child;
      }
      open[i] = last;
    }
    return top;
  };

  let best = start;
  for (let expanded = 0; open.length && expanded < MAX_EXPANSIONS * factor(self.monsterinfo.traits?.reasoning, 0.1, 2); ) {
    const node = pop();
    if (node.done) continue;
    node.done = true;
    expanded++;
    if (node.estimate < best.estimate) best = node;
    const here = at(node);
    if (Math.hypot(goal.x - here.x, goal.y - here.y) <= CELL * 1.5 && Math.abs(goal.z - here.z) <= 48) {
      best = node;
      break;
    }
    for (const [dx, dy] of NEIGHBOURS) {
      const ix = node.ix + dx;
      const iy = node.iy + dy;
      // the first square is stepped to from where the monster really stands
      const z = stepTo(self, sys, node === start ? self.origin : here, ix * CELL, iy * CELL);
      if (z === null) continue;
      const k = key(ix, iy, z);
      const cost = node.cost + Math.hypot(dx * CELL, dy * CELL, z - node.z);
      const known = nodes.get(k);
      if (known && (known.done || known.cost <= cost)) continue;
      const next: Node = { ix, iy, z, cost, estimate: estimate(ix * CELL, iy * CELL, z), from: node, done: false };
      nodes.set(k, next);
      push(next);
    }
  }

  const path: Vec3[] = [];
  for (let n: Node | null = best; n && n !== start; n = n.from) path.push(at(n));
  return path.reverse();
}

/** How long a monster goes on hunting after its last word of the player. */
const GIVE_UP_SECONDS = 60;
/** How long it makes for one place of a search before trying the next. */
const SEARCH_LEG_SECONDS = 5;

/** What a monster knows of its player: where they last were, when, and how far its search of there has got. */
interface Clue {
  at: Vec3;
  time: number;
  searched: number;
  legUntil: number;
}
const clues = new WeakMap<Entity, Clue>();

/** Word of a player: seen, heard, smelled or passed on. It replaces what the monster knew. */
export function noteClue(self: Entity, at: Vec3, sys: EntitySystem, time = sys.timeSeconds): void {
  clues.set(self, { at: { x: at.x, y: at.y, z: at.z }, time, searched: 0, legUntil: 0 });
}

/** How long a scent lasts, and how far apart a player leaves it. */
export const SCENT_SECONDS = 20;
const SCENT_SPACING = 64;
/** How near a monster passes to a scent to pick it up, and how near a player is to be smelled. */
const TRAIL_REACH = 96;
export const NOSE_RANGE = 320;

/** A place smelled, and how old the smell is (the time it was left). */
export interface Scent {
  readonly at: Vec3;
  readonly time: number;
}
const trails = new WeakMap<Entity, Scent[]>();

/** Called as a player moves. Water carries no scent, so wading loses a follower. */
export function dropScent(player: Entity, sys: EntitySystem): void {
  if (player.health <= 0 || player.waterlevel >= 2 || player.flags & EntityFlags.NoTarget) return;
  let trail = trails.get(player);
  if (!trail) trails.set(player, (trail = []));
  const now = sys.timeSeconds;
  while (trail.length && now - trail[0]!.time > SCENT_SECONDS) trail.shift();
  const last = trail[trail.length - 1];
  const o = player.origin;
  // standing still keeps the smell where they stand fresh
  if (last && Math.hypot(o.x - last.at.x, o.y - last.at.y, o.z - last.at.z) < SCENT_SPACING) trail[trail.length - 1] = { at: last.at, time: now };
  else trail.push({ at: { x: o.x, y: o.y, z: o.z }, time: now });
}

/** The freshest of a player's scent within the monster's reach that is newer than `since`. */
export function smellTrail(self: Entity, player: Entity, since: number, sys: EntitySystem): Scent | null {
  const trail = trails.get(player) ?? [];
  for (let i = trail.length - 1; i >= 0; i--) {
    const scent = trail[i]!;
    if (scent.time <= since || sys.timeSeconds - scent.time > SCENT_SECONDS) return null;
    const o = scent.at;
    const reach = TRAIL_REACH * factor(self.monsterinfo.traits?.smell, 0, 2);
    if (reach && Math.hypot(o.x - self.origin.x, o.y - self.origin.y) <= reach && Math.abs(o.z - self.origin.z) <= 48) return scent;
  }
  return null;
}

/** A player close by, smelled: a place some way off in roughly their direction. */
export function smellNear(self: Entity, player: Entity, sys: EntitySystem): Scent | null {
  if (player.health <= 0 || player.waterlevel >= 2 || player.flags & EntityFlags.NoTarget) return null;
  const dx = player.origin.x - self.origin.x;
  const dy = player.origin.y - self.origin.y;
  if (Math.hypot(dx, dy, player.origin.z - self.origin.z) > NOSE_RANGE * factor(self.monsterinfo.traits?.smell, 0, 2)) return null;
  if ((sys.imports.inPHS && !sys.imports.inPHS(self.origin, player.origin)) || !sys.areasConnected(self.origin, player.origin)) return null;
  const angle = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
  return { at: { x: self.origin.x + Math.cos(angle) * 192, y: self.origin.y + Math.sin(angle) * 192, z: self.origin.z }, time: sys.timeSeconds };
}

/** A noise of the player's made since `since` that this monster could hear, as FindTarget judges it. */
function heard(self: Entity, enemy: Entity, since: number, sys: EntitySystem): Entity | null {
  const client = enemy.client!;
  const range = sensesOf(self, sys).hearingRange;
  for (const [noise, at] of [
    [client.sound_entity, client.sound_entity_time],
    [client.sound2_entity, client.sound2_entity_time],
  ] as const) {
    if (!noise || at === undefined || at <= since) continue;
    const o = noise.origin;
    if (Math.hypot(o.x - self.origin.x, o.y - self.origin.y, o.z - self.origin.z) > range) continue;
    if ((sys.imports.inPHS && !sys.imports.inPHS(self.origin, o)) || !sys.areasConnected(self.origin, o)) continue;
    return noise;
  }
  return null;
}

/** The places tried round where the player was last known to be: eight ways, then further out. */
function searchPlace(self: Entity, clue: Clue): Vec3 {
  const n = clue.searched - 1;
  // each monster starts its own way round, and jumps across rather than creeping round
  const angle = (((self.index + n * 3) % 8) * Math.PI) / 4;
  const radius = 192 * (1 + (Math.floor(n / 8) % 3));
  return { x: clue.at.x + Math.cos(angle) * radius, y: clue.at.y + Math.sin(angle) * radius, z: clue.at.z };
}

/**
 * Where a smart monster should step this frame, or null to leave it to id's movement (it can see
 * the player on its own floor, it has had no word for a long time, or it is not one that walks).
 */
export function smartWaypoint(self: Entity, sys: EntitySystem, sees: (enemy: Entity) => boolean): Vec3 | null {
  const enemy = self.enemy;
  if (!enemy || self.health <= 0 || self.flags & (EntityFlags.Fly | EntityFlags.Swim | EntityFlags.Stationary) || !self.groundentity) return null;
  const now = sys.timeSeconds;
  // back on the ground after a leap: one that fell short is not tried again
  const jumped = leaping.get(self);
  if (jumped) {
    leaping.delete(self);
    routes.delete(self);
    if (Math.hypot(jumped.at.x - self.origin.x, jumped.at.y - self.origin.y) > CELL * 2 || Math.abs(jumped.at.z - self.origin.z) > STEP * 2) {
      let bad = failed.get(self);
      if (!bad) failed.set(self, (bad = new Set()));
      bad.add(jumped.key);
    }
  }
  let goal: Vec3;
  if (enemy.classname === 'player_noise') {
    goal = enemy.origin;
  } else {
    if (!enemy.client || enemy.health <= 0 || enemy.deadflag !== DeadFlag.Alive) return null;
    let clue = clues.get(self);
    if (sees(enemy)) {
      // a clever one that loses sight makes for where the player was heading, not where they were
      const ahead = Math.max(0, (self.monsterinfo.traits?.reasoning ?? 5) - 5) * 0.2;
      const to = { x: enemy.origin.x + enemy.velocity.x * ahead, y: enemy.origin.y + enemy.velocity.y * ahead, z: enemy.origin.z };
      // on a mapped level, a guess that is off the map is no place to make for
      noteClue(self, sys.navGraph && sys.navGraph.nearest(to) === undefined ? enemy.origin : to, sys);
      if (Math.abs(enemy.origin.z - self.origin.z) <= (sys.navGraph ? STEP : STEP * 2)) {
        routes.delete(self);
        return null;
      }
      clue = clues.get(self)!;
    } else {
      const noise = heard(self, enemy, clue?.time ?? 0, sys);
      // the nose comes after the ears, and does not overrule word less than a second old
      const scent = noise ? null : (smellTrail(self, enemy, clue?.time ?? 0, sys) ?? (!clue || now - clue.time > 1 ? smellNear(self, enemy, sys) : null));
      if (noise || scent) {
        noteClue(self, noise ? noise.origin : scent!.at, sys, noise ? now : scent!.time);
        // the trail's next scent is a step on: keep the way while it still leads there
        if (noise) routes.delete(self);
        clue = clues.get(self)!;
      }
    }
    const t = self.monsterinfo.traits;
    if (!clue || now - clue.time > GIVE_UP_SECONDS * factor(t?.memory, 0.1, 3)) return null;
    // a monster without much persistence tries only a few places before it gives up
    if (t && t.persistence < 8 && clue.searched > t.persistence * 3) return null;

    goal = clue.searched ? searchPlace(self, clue) : clue.at;
    const there = Math.hypot(goal.x - self.origin.x, goal.y - self.origin.y) <= CELL * 1.5 && Math.abs(goal.z - self.origin.z) <= 48;
    if (there || (clue.searched > 0 && now >= clue.legUntil)) {
      clue.searched++;
      clue.legUntil = now + SEARCH_LEG_SECONDS;
      routes.delete(self);
      goal = searchPlace(self, clue);
    }
  }

  let route = routes.get(self);
  if (!route || now >= route.until || route.next >= route.points.length) {
    // spread the searches of a crowd over different frames
    let mapped = mapRoute(self, goal, sys);
    let points = mapped?.points;
    const away = (p: Vec3 | undefined) => (p ? Math.hypot(p.x - goal.x, p.y - goal.y, p.z - goal.z) : Infinity);
    // where the map has no whole way for this monster, the floor may get it closer
    if (away(points?.[points.length - 1]) > CELL * 2) {
      const floor = findPath(self, goal, sys);
      if (!points || away(floor[floor.length - 1]) < away(points[points.length - 1])) [points, mapped] = [floor, null];
    }
    points ??= [];
    const end = points[points.length - 1];
    // a search that fell short costs the most and changes least, so it waits longer
    const short = !end || Math.hypot(end.x - goal.x, end.y - goal.y) > CELL * 2;
    route = { ...mapped, points, next: 0, until: now + REPLAN_SECONDS * (short ? 3 : 1) + (self.index % 8) * 0.05 };
    routes.set(self, route);
  }
  while (route.next < route.points.length - 1) {
    const p = route.points[route.next]!;
    if (Math.hypot(p.x - self.origin.x, p.y - self.origin.y) > CELL * 0.75) break;
    // on the map, a point a floor above or below is not yet reached
    if (route.steps && Math.abs(p.z - self.origin.z) > STEP * 2) break;
    route.next++;
  }
  const step = route.steps?.[route.next];
  if (step && step.kind !== NAV_WALK) {
    const before = route.next > 0 ? route.steps![route.next - 1]!.to : route.from!;
    const edge = sys.navGraph!.point(before);
    // from the brink it was proven from
    if (Math.hypot(edge.x - self.origin.x, edge.y - self.origin.y) <= CELL && Math.abs(edge.z - self.origin.z) <= STEP * 2) {
      leap(self, step.at, step.at.z > self.origin.z - STEP ? 24 : 8, sys);
      leaping.set(self, { key: `${before}>${step.to}`, at: step.at, vx: self.velocity.x, vy: self.velocity.y, until: self.monsterinfo.jump_time! });
    }
  }
  return route.points[route.next] ?? null;
}

/** The idle monsters near enough to hear `caller` when it spots a player. */
export function monstersToAlert(caller: Entity, sys: EntitySystem): Entity[] {
  const heard: Entity[] = [];
  sys.forEachEntity((e) => {
    if (e === caller || !e.inUse || !(e.svflags & ServerFlags.Monster) || e.enemy || e.health <= 0 || e.deadflag !== DeadFlag.Alive) return;
    // an ambusher waits to see for itself
    if (e.spawnflags & 1) return;
    if (Math.hypot(e.origin.x - caller.origin.x, e.origin.y - caller.origin.y, e.origin.z - caller.origin.z) > ALERT_RADIUS * factor(caller.monsterinfo.traits?.reasoning, 0, 2)) return;
    if (sys.imports.inPHS && !sys.imports.inPHS(caller.origin, e.origin)) return;
    heard.push(e);
  });
  return heard;
}

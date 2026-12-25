/**
 * The movement graph: standable (and swimmable) positions flooded out from the player start,
 * each edge proven by running Pmove from one node to the next. Doors, breakables and removable
 * walls are left out while flooding; an edge that passes through one records it in `gates`.
 */
import { overlapsSweep, type MapCollision, type Solid } from './collision.js';
import type { MapEntity, Point } from './entities.js';
import { DUCK_MAXS, STAND_MAXS, STAND_MINS, Walker } from './walker.js';

export type EdgeKind = 'walk' | 'drop' | 'jump' | 'ladder' | 'swim' | 'lift';

export interface MoveNode {
  readonly id: number;
  /** player origin */
  readonly position: Point;
  readonly crouched: boolean;
  readonly water: boolean;
}

export interface MoveEdge {
  readonly from: number;
  readonly to: number;
  readonly kind: EdgeKind;
  /** seconds */
  readonly cost: number;
  /** brush entities that must be out of the way */
  readonly gates: readonly number[];
  /** touch triggers passed through on the way, which fire without stopping at a node */
  readonly touches: readonly number[];
}

export interface MovementGraph {
  readonly nodes: readonly MoveNode[];
  readonly edges: readonly MoveEdge[];
  readonly out: readonly (readonly MoveEdge[])[];
  readonly start: number;
  readonly buildMs: number;
  /** true when the flood stopped at maxNodes */
  readonly truncated: boolean;
}

export interface MovementOptions {
  readonly spacing?: number;
  readonly maxNodes?: number;
  /** Additional spawn positions to seed flooding from (for multi-island / DM outdoor maps). */
  readonly extraStarts?: readonly Point[];
  /** brush entities that are always solid (func_wall, func_button, ...) */
  readonly solids?: readonly Solid[];
  /** brush entities that open or go away: edges through them are marked */
  readonly gates?: readonly Solid[];
  /** trigger volumes to look for along each edge */
  readonly triggers?: readonly Solid[];
  /** plats and elevator doors: rideable movers, each giving lift edges between its two positions */
  readonly lifts?: readonly Lift[];
}

export interface Lift {
  readonly entity: MapEntity;
  /** displacement from where the map draws it while waiting to be ridden */
  readonly rest: Point;
  /** displacement at the far end of the ride */
  readonly moved: Point;
  /** units per second */
  readonly speed: number;
  /** true when something must be activated before it moves */
  readonly gated: boolean;
}

const RUN = 300;
const CROUCH = 100;
const WAIT_LIFT = 1;
const DIRECTIONS = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]] as const;

interface Trip {
  /** where it ended */
  position: [number, number, number];
  crouched: boolean;
  water: boolean;
  kind: EdgeKind;
  seconds: number;
  /** positions passed through, start first, with the stance that got there */
  path: Step[];
}

interface Step {
  at: Point;
  crouched: boolean;
}

export function buildMovementGraph(world: MapCollision, start: Point, options: MovementOptions = {}): MovementGraph {
  const began = performance.now();
  const spacing = options.spacing ?? 32;
  const maxNodes = options.maxNodes ?? 60000;
  const base = options.solids ?? [];
  const gates = options.gates ?? [];
  const nodes: MoveNode[] = [];
  const edges: MoveEdge[] = [];
  const out: MoveEdge[][] = [];
  const columns = new Map<string, number[]>();
  // undefined: the movers at rest
  const nodeSolids: (readonly Solid[] | undefined)[] = [];
  const queue: number[] = [];
  const walker = new Walker(world, base);
  let truncated = false;

  const columnKey = (x: number, y: number) => `${Math.round(x / spacing)},${Math.round(y / spacing)}`;

  const find = (p: Point, crouched: boolean, water: boolean): number | undefined =>
    columns.get(columnKey(p[0], p[1]))?.find((id) => {
      const n = nodes[id]!;
      return n.water === water && (water || n.crouched === crouched) && Math.abs(n.position[2] - p[2]) <= 16 && sameSpot(p, n.position);
    });

  /** unsnapped endpoints in one column can be either side of a wall: merge only with nothing between */
  const sameSpot = (a: Point, b: Point): boolean => {
    if (Math.abs(a[0] - b[0]) <= 1 && Math.abs(a[1] - b[1]) <= 1) return true;
    const z = Math.max(a[2], b[2]) + 1;
    const t = world.trace({ x: a[0], y: a[1], z }, STAND_MINS, DUCK_MAXS, { x: b[0], y: b[1], z }, base);
    return !t.startsolid && t.fraction === 1;
  };

  const add = (p: Point, crouched: boolean, water: boolean, solids?: readonly Solid[]): number | undefined => {
    const existing = find(p, crouched, water);
    if (existing !== undefined) return existing;
    if (nodes.length >= maxNodes) {
      truncated = true;
      return undefined;
    }
    const id = nodes.length;
    nodes.push({ id, position: p, crouched, water });
    nodeSolids[id] = solids;
    out.push([]);
    const key = columnKey(p[0], p[1]);
    const column = columns.get(key);
    if (column) column.push(id);
    else columns.set(key, [id]);
    queue.push(id);
    return id;
  };

  /** the grid point of the column the player ended in, if the hull fits and rests there */
  const snap = (p: [number, number, number], crouched: boolean, solids: readonly Solid[]): [number, number, number] => {
    const x = Math.round(p[0] / spacing) * spacing;
    const y = Math.round(p[1] / spacing) * spacing;
    const maxs = crouched ? DUCK_MAXS : STAND_MAXS;
    const across = world.trace({ x: p[0], y: p[1], z: p[2] + 1 }, STAND_MINS, maxs, { x, y, z: p[2] + 1 }, solids);
    if (across.startsolid || across.fraction < 1) return p;
    const down = world.trace({ x, y, z: p[2] + 1 }, STAND_MINS, maxs, { x, y, z: p[2] - 18 }, solids);
    if (down.startsolid || down.fraction === 1 || (down.planeNormal?.z ?? 0) < 0.7) return p;
    return [x, y, Math.ceil(down.endpos.z * 8) / 8];
  };

  /** the brush entities the player's hull meets along a path, in whichever stance each step was made */
  const crossed = (path: readonly Step[], volumes: readonly Solid[], mask?: number): number[] => {
    const hit: number[] = [];
    for (const volume of volumes) {
      for (let i = 1; i < path.length; i++) {
        const maxs = path[i]!.crouched ? DUCK_MAXS : STAND_MAXS;
        const [p, q] = [path[i - 1]!.at, path[i]!.at];
        const a = { x: p[0], y: p[1], z: p[2] + 0.25 };
        const b = { x: q[0], y: q[1], z: q[2] + 0.25 };
        if (!overlapsSweep(volume, a, STAND_MINS, maxs, b)) continue;
        const t = world.traceSolid(volume, a, STAND_MINS, maxs, b, mask);
        if (t.startsolid || t.fraction < 1) {
          hit.push(volume.entity);
          break;
        }
      }
    }
    return hit;
  };

  const link = (from: number, trip: Trip, to: number) => {
    if (from === to) return;
    const old = out[from]!.findIndex((e) => e.to === to);
    const edge: MoveEdge = { from, to, kind: trip.kind, cost: trip.seconds, gates: crossed(trip.path, gates), touches: crossed(trip.path, options.triggers ?? [], 0xffffffff) };
    if (old < 0) out[from]!.push(edge);
    else if (out[from]![old]!.cost > edge.cost) out[from]![old] = edge;
  };

  const step = (b: { position: Point; crouched: boolean }): Step => ({ at: b.position, crouched: b.crouched });

  /** fall with no input until the player rests or floats */
  const settle = (trip: Trip): boolean => {
    for (let i = 0; i < 60; i++) {
      const b = walker.body;
      if (walker.hurt) return false;
      if (b.onGround || b.waterlevel >= 2) return true;
      walker.step({ yaw: 0, forward: 0, up: 0 }, 50);
      trip.seconds += 0.05;
      trip.path.push(step(walker.body));
    }
    return false;
  };

  const finish = (trip: Trip, solids: readonly Solid[]): Trip => {
    const b = walker.body;
    trip.water = b.waterlevel >= 2;
    trip.crouched = b.crouched;
    trip.position = trip.water ? b.position : snap(b.position, b.crouched, solids);
    trip.path.push({ at: trip.position, crouched: trip.crouched });
    return trip;
  };

  /** run (or crouch, or jump) from `from` towards the grid point (tx, ty) */
  const move = (from: MoveNode, tx: number, ty: number, mode: 'run' | 'duck' | 'jump', solids: readonly Solid[]): Trip | undefined => {
    const [sx, sy, sz] = from.position;
    const dx = tx - sx;
    const dy = ty - sy;
    const distance = Math.hypot(dx, dy);
    if (distance < 1) return undefined;
    const ux = dx / distance;
    const uy = dy / distance;
    const yaw = (Math.atan2(uy, ux) * 180) / Math.PI;
    const speed = mode === 'duck' ? CROUCH : RUN;
    const msec = mode === 'jump' ? 25 : 50;
    walker.reset(from.position, mode === 'jump' ? [0, 0, 0] : [ux * speed, uy * speed, 0], mode === 'duck', true, solids);
    const trip: Trip = { position: [sx, sy, sz], crouched: false, water: false, kind: mode === 'jump' ? 'jump' : 'walk', seconds: 0, path: [{ at: from.position, crouched: from.crouched }] };
    let stalled = 0;
    let along = 0;
    for (let frame = 0; frame < 48; frame++) {
      const before = along;
      // a jump holds the key only to leave the ground
      const b = walker.step({ yaw, forward: 400, up: mode === 'duck' ? -200 : mode === 'jump' && frame === 0 ? 200 : 0 }, msec);
      trip.seconds += msec / 1000;
      trip.path.push(step(b));
      if (walker.hurt) return undefined;
      along = (b.position[0] - sx) * ux + (b.position[1] - sy) * uy;
      const across = Math.abs((b.position[0] - sx) * uy - (b.position[1] - sy) * ux);
      if (across > 16) return undefined;
      if (b.waterlevel >= 2) return finish(trip, solids);
      if (along >= distance - 6) {
        // the time a runner already at speed takes, not counting the last frame's overshoot
        if (mode !== 'jump' && b.onGround) trip.seconds = distance / speed;
        if (!b.onGround) {
          if (mode !== 'jump') trip.kind = 'drop';
          if (!settle(trip)) return undefined;
        }
        return finish(trip, solids);
      }
      stalled = along - before < 0.5 && b.onGround ? stalled + 1 : 0;
      if (stalled > 2) return undefined;
      if (mode === 'jump' && frame > 2 && b.onGround) return undefined;
    }
    return undefined;
  };

  /** swim, or climb, towards a point in space */
  const swim = (from: MoveNode, target: Point, solids: readonly Solid[]): Trip | undefined => {
    walker.reset(from.position, [0, 0, 0], false, false, solids);
    const trip: Trip = { position: [...from.position], crouched: false, water: true, kind: 'swim', seconds: 0, path: [{ at: from.position, crouched: from.crouched }] };
    for (let frame = 0; frame < 40; frame++) {
      const p = walker.body.position;
      const dx = target[0] - p[0];
      const dy = target[1] - p[1];
      const dz = target[2] - p[2];
      const flat = Math.hypot(dx, dy);
      if (flat < 12 && Math.abs(dz) < 16) return settle(trip) ? finish(trip, solids) : undefined;
      const b = walker.step({ yaw: (Math.atan2(dy, dx) * 180) / Math.PI, forward: flat > 8 ? 300 : 0, up: dz > 8 ? 200 : dz < -8 ? -200 : 1 }, 50);
      trip.seconds += 0.05;
      trip.path.push(step(b));
      if (walker.hurt) return undefined;
      // out of the water: the surface jump or a ledge
      if (b.waterlevel < 2 && b.onGround) return finish(trip, solids);
    }
    return undefined;
  };

  /** out of the water: swim up and at a ledge until standing on it (the water jump) */
  const leave = (from: MoveNode, ux: number, uy: number, solids: readonly Solid[]): Trip | undefined => {
    const yaw = (Math.atan2(uy, ux) * 180) / Math.PI;
    walker.reset(from.position, [0, 0, 0], false, false, solids);
    const trip: Trip = { position: [...from.position], crouched: false, water: false, kind: 'swim', seconds: 0, path: [{ at: from.position, crouched: from.crouched }] };
    for (let frame = 0; frame < 40; frame++) {
      const b = walker.step({ yaw, forward: 300, up: 200 }, 50);
      trip.seconds += 0.05;
      trip.path.push(step(b));
      if (walker.hurt) return undefined;
      if (b.onGround && b.waterlevel < 2) return finish(trip, solids);
    }
    return undefined;
  };

  const climb = (from: MoveNode, ux: number, uy: number, solids: readonly Solid[]): Trip | undefined => {
    const yaw = (Math.atan2(uy, ux) * 180) / Math.PI;
    walker.reset(from.position, [0, 0, 0], false, !from.water, solids);
    const trip: Trip = { position: [...from.position], crouched: false, water: false, kind: 'ladder', seconds: 0, path: [{ at: from.position, crouched: from.crouched }] };
    let last = from.position[2];
    let stalled = 0;
    for (let frame = 0; frame < 200; frame++) {
      const b = walker.step({ yaw, forward: 200, up: 200 }, 50);
      trip.seconds += 0.05;
      trip.path.push(step(b));
      if (walker.hurt) return undefined;
      if (b.onGround && b.position[2] > from.position[2] + 24) {
        const ahead = world.trace(vec(b.position), STAND_MINS, STAND_MAXS, { x: b.position[0] + ux, y: b.position[1] + uy, z: b.position[2] }, solids);
        if (!(ahead.fraction < 1 && (ahead.contents ?? 0) & 0x20000000)) return finish(trip, solids);
      }
      stalled = Math.abs(b.position[2] - last) < 0.5 && b.onGround ? stalled + 1 : 0;
      last = b.position[2];
      if (stalled > 6) return undefined;
    }
    return undefined;
  };

  const vec = (p: Point) => ({ x: p[0], y: p[1], z: p[2] });
  const ladderAhead = (p: Point, ux: number, uy: number): boolean => {
    const t = world.trace(vec(p), STAND_MINS, STAND_MAXS, { x: p[0] + ux * spacing, y: p[1] + uy * spacing, z: p[2] }, base);
    return t.fraction < 1 && ((t.contents ?? 0) & 0x20000000) !== 0;
  };

  const take = (from: number, trip: Trip | undefined, solids: readonly Solid[] | undefined): boolean => {
    if (!trip) return false;
    const to = add(trip.position, trip.crouched, trip.water, solids === everywhere ? undefined : solids);
    if (to === undefined) return false;
    // a different floor in the same column is another node, so this edge always ends where it was proven to
    link(from, trip, to);
    return true;
  };

  const expand = (id: number) => {
    const node = nodes[id]!;
    const solids = nodeSolids[id] ?? everywhere;
    const gx = Math.round(node.position[0] / spacing);
    const gy = Math.round(node.position[1] / spacing);
    if (node.water) {
      for (const [ix, iy] of DIRECTIONS) if ((!ix || !iy) && ladderAhead(node.position, ix, iy)) take(id, climb(node, ix, iy, solids), solids);
      for (const [ix, iy] of DIRECTIONS) {
        if (ix && iy) continue;
        for (const dz of [0, 32, -32]) take(id, swim(node, [(gx + ix) * spacing, (gy + iy) * spacing, node.position[2] + dz], solids), solids);
      }
      take(id, swim(node, [node.position[0], node.position[1], node.position[2] + 32], solids), solids);
      take(id, swim(node, [node.position[0], node.position[1], node.position[2] - 32], solids), solids);
      // near the surface, try to get out
      if (!(world.contents({ x: node.position[0], y: node.position[1], z: node.position[2] + 40 }) & 0x38)) {
        for (const [ix, iy] of DIRECTIONS) if (!ix || !iy) take(id, leave(node, ix, iy, solids), solids);
      }
      return;
    }
    for (const [ix, iy] of DIRECTIONS) {
      const tx = (gx + ix) * spacing;
      const ty = (gy + iy) * spacing;
      let trip = move(node, tx, ty, node.crouched ? 'duck' : 'run', solids);
      // stand up from a crouch where there is room; crouch where standing does not fit
      if (node.crouched) {
        const up = move(node, tx, ty, 'run', solids);
        if (up && !up.crouched) trip = up;
      } else if (!trip) trip = move(node, tx, ty, 'duck', solids);
      const walked = take(id, trip, solids);
      if (!node.crouched && (!walked || trip!.kind === 'drop')) {
        for (const cells of [1, 2, 3]) take(id, move(node, (gx + ix * cells) * spacing, (gy + iy * cells) * spacing, 'jump', solids), solids);
      }
      if (!(ix && iy) && !node.crouched && ladderAhead(node.position, ix, iy)) take(id, climb(node, ix, iy, solids), solids);
    }
  };

  // PutClientInServer puts the player a unit up, then they fall to the floor
  walker.reset([start[0], start[1], start[2] + 9], [0, 0, 0], false, false);
  const fall: Trip = { position: [...start], crouched: false, water: false, kind: 'drop', seconds: 0, path: [] };
  if (!settle(fall)) throw new Error('player start does not come to rest');
  const rest = finish(fall, base);
  const origin = add(rest.position, false, rest.water)!;

  /** where a player can stand on the mover at (x, y) when it is displaced by `move` */
  const standOn = (lift: Lift, move: Point, x: number, y: number): { at: Point; solids: Solid[] } | undefined => {
    const solid = world.solid(lift.entity, move);
    const solids = [...base, solid];
    for (let z = solid.mins[2] + 24; z <= solid.maxs[2] + 40; z += 8) {
      const t = world.trace({ x, y, z }, STAND_MINS, STAND_MAXS, { x, y, z: z - 9 }, solids);
      if (!t.startsolid && t.fraction < 1 && t.entity === lift.entity.id) return { at: [x, y, Math.ceil(t.endpos.z * 8) / 8], solids };
    }
    return undefined;
  };

  // movers rest where they wait for a rider, for everything that does not say otherwise
  const resting = (options.lifts ?? []).map((l) => world.solid(l.entity, l.rest));
  const everywhere = resting.length ? [...base, ...resting] : base;
  const rides: MoveEdge[] = [];
  for (const lift of options.lifts ?? []) {
    const { mins, maxs } = lift.entity;
    const seconds = Math.hypot(lift.moved[0] - lift.rest[0], lift.moved[1] - lift.rest[1], lift.moved[2] - lift.rest[2]) / lift.speed + WAIT_LIFT;
    for (let x = Math.ceil(mins[0] / spacing) * spacing; x <= maxs[0]; x += spacing) {
      for (let y = Math.ceil(mins[1] / spacing) * spacing; y <= maxs[1]; y += spacing) {
        const here = standOn(lift, lift.rest, x, y);
        const there = standOn(lift, lift.moved, x, y);
        if (!here || !there) continue;
        // the rider must also fit all the way through the ride, not only at its ends
        const ride = world.trace({ x, y, z: here.at[2] + 0.25 }, STAND_MINS, STAND_MAXS, { x, y, z: there.at[2] + 0.25 }, base);
        if (ride.startsolid || ride.fraction < 1) continue;
        const path = [{ at: here.at, crouched: false }, { at: there.at, crouched: false }];
        const a = add(here.at, false, false, here.solids);
        const b = add(there.at, false, false, there.solids);
        if (a === undefined || b === undefined || a === b) continue;
        const through = [...(lift.gated ? [lift.entity.id] : []), ...crossed(path, gates)];
        const touches = crossed(path, options.triggers ?? [], 0xffffffff);
        rides.push({ from: a, to: b, kind: 'lift', cost: seconds, gates: through, touches }, { from: b, to: a, kind: 'lift', cost: seconds, gates: through, touches });
      }
    }
  }
  nodeSolids[origin] = undefined;

  for (const extra of options.extraStarts ?? []) {
    walker.reset([extra[0], extra[1], extra[2] + 9], [0, 0, 0], false, false);
    const extraFall: Trip = { position: [...extra], crouched: false, water: false, kind: 'drop', seconds: 0, path: [] };
    if (!settle(extraFall)) continue;
    const extraRest = finish(extraFall, base);
    const extraId = add(extraRest.position, false, extraRest.water);
    if (extraId !== undefined) nodeSolids[extraId] = undefined;
  }

  for (let head = 0; head < queue.length; head++) {
    expand(queue[head]!);
  }
  for (const ride of rides) out[ride.from]!.push(ride);
  for (const list of out) edges.push(...list);
  return { nodes, edges, out, start: origin, buildMs: performance.now() - began, truncated };
}

/**
 * The server's view of where entities are: a port of id Software's sv_world.c.
 *
 * Entities are linked into a small fixed tree of area nodes (depth 4 over the world's
 * bounds, split on x or y). Traces and point-contents first hit the world BSP, then
 * every solid entity whose box overlaps the move: brush entities (doors, plats) through
 * their own submodel moved to their origin and angles, everything else through a box
 * hull. Triggers are kept in a separate list and never block movement.
 *
 * This replaces the old shortcuts where every entity collided as an axis-aligned box
 * with contents 1, point contents always returned 0, and freed entities stayed linked.
 */
import {
  CONTENTS_DEADMONSTER,
  CONTENTS_MONSTER,
  CONTENTS_PLAYER,
  CONTENTS_PROJECTILE,
  boxLeafnums,
  headnodeForBox,
  pointContents,
  transformedBoxTrace,
  transformedPointContents,
  traceBox,
  type CollisionModel,
  type CollisionTraceResult,
  type Vec3,
} from '@quake2ts/shared';
import { ServerFlags, Solid } from '@quake2ts/game';

/**
 * The rerelease server's contents for an entity's box: what it is, so a player's move passes
 * through projectiles (the game touches them after the move, G_TouchProjectiles) and a trace
 * without CONTENTS_PLAYER passes through players.
 */
function boxContents(ent: { svflags: number }): number {
  if (ent.svflags & ServerFlags.DeadMonster) return CONTENTS_DEADMONSTER;
  if (ent.svflags & ServerFlags.Monster) return CONTENTS_MONSTER;
  if (ent.svflags & ServerFlags.Player) return CONTENTS_PLAYER;
  if (ent.svflags & ServerFlags.Projectile) return CONTENTS_PROJECTILE;
  return CONTENTS_MONSTER;
}

/** The fields sv_world.c reads and writes on an edict. Game entities satisfy it. */
export interface WorldEntity {
  readonly index: number;
  inUse: boolean;
  solid: Solid;
  svflags: number;
  origin: Vec3;
  angles: Vec3;
  mins: Vec3;
  maxs: Vec3;
  absmin: Vec3;
  absmax: Vec3;
  size: Vec3;
  modelindex: number;
  linkcount: number;
  /** s.old_origin: SV_LinkEdict makes it the origin on an entity's first link. */
  old_origin?: Vec3;
  owner: WorldEntity | null;
}

export interface WorldTraceResult<E extends WorldEntity> extends CollisionTraceResult {
  /** The world entity for a hit on map geometry or no hit at all, as in the original. */
  ent: E;
}

/** Where a linked entity is, for PVS culling when frames are built. */
export interface LinkInfo {
  readonly clusters: readonly number[];
  /** More clusters than the original's MAX_ENT_CLUSTERS (16): treat as visible from anywhere it could be. */
  readonly clustersOverflow: boolean;
  readonly areanum: number;
  readonly areanum2: number;
}

export const enum AreaType {
  Solid = 1,
  Triggers = 2,
}

const AREA_DEPTH = 4;
const MAX_TOTAL_ENT_LEAFS = 128;
const MAX_ENT_CLUSTERS = 16;

interface AreaNode<E> {
  axis: -1 | 0 | 1;
  dist: number;
  children: [AreaNode<E> | null, AreaNode<E> | null];
  readonly solids: E[];
  readonly triggers: E[];
}

interface Link<E> {
  node: AreaNode<E>;
  list: E[];
  info: LinkInfo;
}

export interface WorldOptions {
  readonly model: CollisionModel;
  /** Headnode of the submodel an entity's modelindex names ("*3" → submodel 3), or undefined if it is not one. */
  readonly submodelHeadnode: (modelindex: number) => number | undefined;
  /** 3.21's CM_HeadnodeForBox: every box is CONTENTS_MONSTER (the rerelease says what the entity is). */
  readonly classic?: boolean;
}

const vec = (x: number, y: number, z: number): Vec3 => ({ x, y, z });
/** A vec3_t of floats: SV_LinkEdict adds floats, so every sum is rounded as C's is. */
const fvec3 = (x: number, y: number, z: number): Vec3 => ({ x: Math.fround(x), y: Math.fround(y), z: Math.fround(z) });
const axisOf = (v: Vec3, axis: 0 | 1 | 2) => (axis === 0 ? v.x : axis === 1 ? v.y : v.z);

export class World<E extends WorldEntity> {
  private readonly model: CollisionModel;
  private readonly submodelHeadnode: (modelindex: number) => number | undefined;
  private readonly root: AreaNode<E>;
  private readonly links = new Map<E, Link<E>>();
  private readonly traceScratch: E[] = [];
  private worldEntity: E | null = null;
  private readonly classic: boolean;

  constructor(options: WorldOptions) {
    this.model = options.model;
    this.submodelHeadnode = options.submodelHeadnode;
    this.classic = options.classic ?? false;
    const world = this.model.bmodels[0];
    this.root = this.createAreaNode(0, world.mins, world.maxs);
  }

  /** The entity traces report when they hit map geometry (edict 0). Must be set before tracing. */
  setWorldEntity(world: E): void {
    this.worldEntity = world;
  }

  /** SV_CreateAreaNode. */
  private createAreaNode(depth: number, mins: Vec3, maxs: Vec3): AreaNode<E> {
    const node: AreaNode<E> = { axis: -1, dist: 0, children: [null, null], solids: [], triggers: [] };
    if (depth === AREA_DEPTH) return node;

    const axis: 0 | 1 = maxs.x - mins.x > maxs.y - mins.y ? 0 : 1;
    node.axis = axis;
    node.dist = 0.5 * (axisOf(maxs, axis) + axisOf(mins, axis));
    const maxs1 = axis === 0 ? vec(node.dist, maxs.y, maxs.z) : vec(maxs.x, node.dist, maxs.z);
    const mins2 = axis === 0 ? vec(node.dist, mins.y, mins.z) : vec(mins.x, node.dist, mins.z);
    node.children[0] = this.createAreaNode(depth + 1, mins2, maxs);
    node.children[1] = this.createAreaNode(depth + 1, mins, maxs1);
    return node;
  }

  /** SV_UnlinkEdict: call before an entity is freed or moved out of the world. */
  unlink(ent: E): void {
    const link = this.links.get(ent);
    if (!link) return;
    const idx = link.list.indexOf(ent);
    if (idx !== -1) link.list.splice(idx, 1);
    this.links.delete(ent);
  }

  isLinked(ent: E): boolean {
    return this.links.has(ent);
  }

  linkInfo(ent: E): LinkInfo | undefined {
    return this.links.get(ent)?.info;
  }

  /** SV_LinkEdict: sets size, absmin and absmax, finds the entity's clusters and areas, and files it in the area tree. */
  link(ent: E): void {
    this.unlink(ent);
    if (ent === this.worldEntity || ent.index === 0) return; // the world is not linked
    if (!ent.inUse) return;

    ent.size = fvec3(ent.maxs.x - ent.mins.x, ent.maxs.y - ent.mins.y, ent.maxs.z - ent.mins.z);

    const { origin, angles } = ent;
    if (ent.solid === Solid.Bsp && (angles.x || angles.y || angles.z)) {
      // A rotated brush model can reach as far as its farthest corner in any direction.
      let max = 0;
      for (const v of [ent.mins.x, ent.mins.y, ent.mins.z, ent.maxs.x, ent.maxs.y, ent.maxs.z]) {
        if (Math.abs(v) > max) max = Math.abs(v);
      }
      ent.absmin = fvec3(origin.x - max, origin.y - max, origin.z - max);
      ent.absmax = fvec3(origin.x + max, origin.y + max, origin.z + max);
    } else {
      ent.absmin = fvec3(origin.x + ent.mins.x, origin.y + ent.mins.y, origin.z + ent.mins.z);
      ent.absmax = fvec3(origin.x + ent.maxs.x, origin.y + ent.maxs.y, origin.z + ent.maxs.z);
    }
    // Movement is clipped an epsilon away from edges, so check boxes that don't quite touch.
    ent.absmin = fvec3(ent.absmin.x - 1, ent.absmin.y - 1, ent.absmin.z - 1);
    ent.absmax = fvec3(ent.absmax.x + 1, ent.absmax.y + 1, ent.absmax.z + 1);

    const info = this.findClusters(ent.absmin, ent.absmax);
    // if first time, make sure old_origin is valid
    if (!ent.linkcount) ent.old_origin = { ...ent.origin };
    ent.linkcount += 1;

    if (ent.solid === Solid.Not) return;

    let node = this.root;
    while (node.axis !== -1) {
      if (axisOf(ent.absmin, node.axis) > node.dist) node = node.children[0]!;
      else if (axisOf(ent.absmax, node.axis) < node.dist) node = node.children[1]!;
      else break; // crosses the split
    }
    const list = ent.solid === Solid.Trigger ? node.triggers : node.solids;
    list.push(ent);
    this.links.set(ent, { node, list, info });
  }

  private findClusters(absmin: Vec3, absmax: Vec3): LinkInfo {
    const leafs = boxLeafnums(this.model, absmin, absmax, 0, MAX_TOTAL_ENT_LEAFS);
    const clusters: number[] = [];
    let areanum = 0;
    let areanum2 = 0;
    let overflow = false;
    for (const leafIndex of leafs) {
      const leaf = this.model.leaves[leafIndex];
      if (leaf.area) {
        // Doors may straddle two areas; nothing should need more.
        if (areanum && areanum !== leaf.area) areanum2 = leaf.area;
        else areanum = leaf.area;
      }
      if (leaf.cluster === -1) continue;
      if (clusters.includes(leaf.cluster)) continue;
      if (clusters.length === MAX_ENT_CLUSTERS) {
        overflow = true;
        continue;
      }
      clusters.push(leaf.cluster);
    }
    return { clusters, clustersOverflow: overflow || leafs.length >= MAX_TOTAL_ENT_LEAFS, areanum, areanum2 };
  }

  /** SV_AreaEdicts: linked entities of one kind whose boxes touch mins..maxs. */
  areaEdicts(mins: Vec3, maxs: Vec3, type: AreaType): E[] {
    const found: E[] = [];
    this.collectAreaEdicts(this.root, mins.x, mins.y, mins.z, maxs.x, maxs.y, maxs.z, type, found);
    return found;
  }

  /** Collects indices of both solid and trigger entities touching mins..maxs in a single pass. */
  areaEdictIndices(mins: Vec3, maxs: Vec3): number[] {
    const found: number[] = [];
    this.collectAreaIndices(this.root, mins.x, mins.y, mins.z, maxs.x, maxs.y, maxs.z, found);
    return found;
  }

  private collectAreaIndices(
    node: AreaNode<E>,
    minX: number,
    minY: number,
    minZ: number,
    maxX: number,
    maxY: number,
    maxZ: number,
    found: number[],
  ): void {
    const solids = node.solids;
    for (let i = 0; i < solids.length; i += 1) {
      const check = solids[i]!;
      if (check.solid === Solid.Not) continue;
      if (
        check.absmin.x > maxX || check.absmin.y > maxY || check.absmin.z > maxZ ||
        check.absmax.x < minX || check.absmax.y < minY || check.absmax.z < minZ
      ) {
        continue;
      }
      found.push(check.index);
    }
    const triggers = node.triggers;
    for (let i = 0; i < triggers.length; i += 1) {
      const check = triggers[i]!;
      if (check.solid === Solid.Not) continue;
      if (
        check.absmin.x > maxX || check.absmin.y > maxY || check.absmin.z > maxZ ||
        check.absmax.x < minX || check.absmax.y < minY || check.absmax.z < minZ
      ) {
        continue;
      }
      found.push(check.index);
    }
    const axis = node.axis;
    if (axis === -1) return;
    const maxAxis = axis === 0 ? maxX : maxY;
    const minAxis = axis === 0 ? minX : minY;
    if (maxAxis > node.dist) this.collectAreaIndices(node.children[0]!, minX, minY, minZ, maxX, maxY, maxZ, found);
    if (minAxis < node.dist) this.collectAreaIndices(node.children[1]!, minX, minY, minZ, maxX, maxY, maxZ, found);
  }

  private collectAreaEdicts(
    node: AreaNode<E>,
    minX: number,
    minY: number,
    minZ: number,
    maxX: number,
    maxY: number,
    maxZ: number,
    type: AreaType,
    found: E[],
  ): void {
    const list = type === AreaType.Solid ? node.solids : node.triggers;
    for (let i = 0; i < list.length; i += 1) {
      const check = list[i]!;
      if (check.solid === Solid.Not) continue;
      if (
        check.absmin.x > maxX || check.absmin.y > maxY || check.absmin.z > maxZ ||
        check.absmax.x < minX || check.absmax.y < minY || check.absmax.z < minZ
      ) {
        continue;
      }
      found.push(check);
    }
    const axis = node.axis;
    if (axis === -1) return;
    const maxAxis = axis === 0 ? maxX : maxY;
    const minAxis = axis === 0 ? minX : minY;
    if (maxAxis > node.dist) this.collectAreaEdicts(node.children[0]!, minX, minY, minZ, maxX, maxY, maxZ, type, found);
    if (minAxis < node.dist) this.collectAreaEdicts(node.children[1]!, minX, minY, minZ, maxX, maxY, maxZ, type, found);
  }

  /** SV_HullForEntity: the submodel for a brush entity, otherwise a box hull of its size. */
  private hullForEntity(ent: E): number {
    if (ent.solid === Solid.Bsp) {
      const headnode = this.submodelHeadnode(ent.modelindex);
      if (headnode === undefined) throw new Error(`Solid.Bsp entity ${ent.index} has modelindex ${ent.modelindex}, which is not a submodel`);
      return headnode;
    }
    return headnodeForBox(this.model, ent.mins, ent.maxs, this.classic ? CONTENTS_MONSTER : boxContents(ent));
  }

  /** SV_PointContents: the world's contents at p, or'd with every solid entity there. */
  pointContents(p: Vec3): number {
    let contents = pointContents(p, this.model, 0);
    for (const hit of this.areaEdicts(p, p, AreaType.Solid)) {
      const headnode = this.hullForEntity(hit);
      contents |= transformedPointContents(p, this.model, headnode, hit.origin, hit.angles);
    }
    return contents;
  }

  /**
   * SV_Trace: moves a box from start to end through the world and its solid entities.
   * passent, things it owns, and its owner are not checked.
   */
  trace(start: Vec3, mins: Vec3 | null, maxs: Vec3 | null, end: Vec3, passent: E | null, contentmask: number): WorldTraceResult<E> {
    const world = this.worldEntity;
    if (!world) throw new Error('World.trace before setWorldEntity');
    const boxMins = mins ?? vec(0, 0, 0);
    const boxMaxs = maxs ?? vec(0, 0, 0);

    const traceStep = globalThis.process?.env.Q2TS_TRACE_STEP && Boolean((passent as { client?: unknown } | null)?.client)
      && start.x >= 230 && start.x <= 320 && start.y >= -1160 && start.y <= -1090 && start.z >= -110 && start.z <= -10;
    if (traceStep) console.error('TS_TRACE_IN', JSON.stringify({ start, end, mask: contentmask, mins: boxMins, maxs: boxMaxs }));

    let best: WorldTraceResult<E> = {
      ...traceBox({ model: this.model, start, end, mins: boxMins, maxs: boxMaxs, headnode: 0, contentMask: contentmask >>> 0 }),
      ent: world,
    };
    if (best.fraction === 0) return best; // blocked by the world

    // SV_TraceBounds: the box the whole move sweeps, one unit larger.
    const loX = Math.min(start.x, end.x) + boxMins.x - 1;
    const loY = Math.min(start.y, end.y) + boxMins.y - 1;
    const loZ = Math.min(start.z, end.z) + boxMins.z - 1;
    const hiX = Math.max(start.x, end.x) + boxMaxs.x + 1;
    const hiY = Math.max(start.y, end.y) + boxMaxs.y + 1;
    const hiZ = Math.max(start.z, end.z) + boxMaxs.z + 1;

    // SV_ClipMoveToEntities (reusing traceScratch to avoid per-trace array allocation)
    const candidates = this.traceScratch;
    candidates.length = 0;
    this.collectAreaEdicts(this.root, loX, loY, loZ, hiX, hiY, hiZ, AreaType.Solid, candidates);
    for (let i = 0; i < candidates.length; i += 1) {
      const touch = candidates[i]!;
      if (touch.solid === Solid.Not) continue;
      if (touch === passent) continue;
      if (best.allsolid) return best;
      if (passent) {
        if (touch.owner === passent) continue; // own missiles
        if (passent.owner === touch) continue; // owner
      }
      if (traceStep && touch.index === 453) {
        console.error('TS_TRACE_ENTITY453', JSON.stringify({ svflags: touch.svflags, origin: touch.origin,
          mins: touch.mins, maxs: touch.maxs,
          skipDead: !(contentmask & CONTENTS_DEADMONSTER) && Boolean(touch.svflags & ServerFlags.DeadMonster) }));
      }
      if (!(contentmask & CONTENTS_DEADMONSTER) && touch.svflags & ServerFlags.DeadMonster) continue;

      const headnode = this.hullForEntity(touch);
      const angles = touch.solid === Solid.Bsp ? touch.angles : undefined; // boxes don't rotate
      const t = transformedBoxTrace({
        model: this.model,
        start,
        end,
        mins: boxMins,
        maxs: boxMaxs,
        headnode,
        contentMask: contentmask >>> 0,
        origin: touch.origin,
        angles,
      });

      if (traceStep && (t.fraction < best.fraction || t.allsolid || t.startsolid)) {
        console.error('TS_TRACE_TOUCH', JSON.stringify({ id: touch.index, headnode, origin: touch.origin, angles, fraction: t.fraction,
          endpos: t.endpos, normal: t.plane?.normal, allsolid: t.allsolid, startsolid: t.startsolid,
          svflags: touch.svflags, mins: touch.mins, maxs: touch.maxs }));
      }

      if (t.allsolid || t.startsolid || t.fraction < best.fraction) {
        best = best.startsolid ? { ...t, ent: touch, startsolid: true } : { ...t, ent: touch };
      } else if (t.startsolid) {
        best = { ...best, startsolid: true };
      }
    }
    if (globalThis.process?.env.Q2TS_TRACE_MONSTERS && passent?.index === 499) {
      console.error('TS_MONSTEP', JSON.stringify({ start, end, mins: boxMins, maxs: boxMaxs, mask: contentmask, fraction: best.fraction, endpos: best.endpos, normalz: best.plane?.normal.z ?? 0, hit: best.ent?.index ?? -2, allsolid: best.allsolid, startsolid: best.startsolid }));
    }
    if (traceStep) console.error('TS_TRACE_OUT', JSON.stringify({ fraction: best.fraction, endpos: best.endpos,
      normal: best.plane?.normal, ent: best.ent?.index, allsolid: best.allsolid, startsolid: best.startsolid }));
    return best;
  }
}

import { Entity } from './entity.js';
import type { EntitySystem } from './system.js';
import { decodeValue, encodeValue, type SaveValue } from '../save/codec.js';

const MAX_EDICTS = 2048;
const WORLD_INDEX = 0;

export interface EntityPoolSnapshot {
  readonly capacity: number;
  /** In-use entities, in index order. */
  readonly activeOrder: readonly number[];
  /** globals.num_edicts: one past the highest slot ever handed out. */
  readonly numEdicts?: number;
  /** When each free slot below numEdicts was freed (seconds of level time), as [index, freetime]. */
  readonly freeTimes?: readonly (readonly [number, number, number?])[];
  /** Kept for older snapshots; unused. */
  readonly freeList?: readonly number[];
  readonly pendingFree?: readonly number[];
}

/**
 * The game's edict array, handed out as the rerelease's G_Spawn and G_FreeEdict (g_utils.cpp) do:
 *
 * - a new entity takes the lowest free slot after the clients (and the world), but a slot freed
 *   in the last half second is skipped once the level has run two seconds, so a client never
 *   sees one entity turn into another; with none free, the array grows (num_edicts);
 * - a freed entity is out of use at once, and keeps the time it was freed;
 * - iteration is in index order, as every loop over g_edicts is.
 */
/** For each free slot that differs from a cleared one, the fields that do (undefined for unset). */
export type FreedSlotsSnapshot = readonly (readonly [number, readonly (readonly [string, SaveValue | undefined])[]])[];

/** Restored by the pool itself. */
const POOL_FIELDS = new Set(['index', 'inUse', 'classname', 'freetime', 'spawn_count']);

let clearedSlot: Record<string, unknown> | undefined;
/** A slot as G_FreeEdict leaves it. */
function cleared(): Record<string, unknown> {
  if (!clearedSlot) {
    const e = new Entity(-1);
    e.reset();
    clearedSlot = e as unknown as Record<string, unknown>;
  }
  return clearedSlot;
}

export class EntityPool implements Iterable<Entity> {
  private readonly entities: Entity[];
  private numEdicts = 1;
  /** The highest numEdicts has been: a restore can lower it, and slots above may have been used. */
  private highWater = 1;
  /** Level time in seconds, for freetime; the entity system sets it each frame. */
  now = 0;
  /** 3.21's G_Spawn compares float times (level.time - freetime > 0.5), so a slot freed exactly half a second ago can be taken or not by rounding. */
  classic321 = false;

  constructor(maxEntities = MAX_EDICTS) {
    if (maxEntities < 1 || !Number.isInteger(maxEntities)) {
      throw new Error('EntityPool requires a positive integer size');
    }

    this.entities = new Array<Entity>(maxEntities);
    for (let i = 0; i < maxEntities; i += 1) {
      this.entities[i] = new Entity(i);
    }

    const world = this.entities[WORLD_INDEX];
    world.inUse = true;
    world.classname = 'worldspawn';
  }

  get world(): Entity {
    return this.entities[WORLD_INDEX];
  }

  get capacity(): number {
    return this.entities.length;
  }

  /** globals.num_edicts. */
  get count(): number {
    return this.numEdicts;
  }

  get activeCount(): number {
    let count = 0;
    for (const _ of this) {
      count += 1;
    }
    return count;
  }

  getByIndex(index: number): Entity | undefined {
    return this.entities[index];
  }

  /** Number of reserved client slots (edicts 1..maxClients). */
  get maxClients(): number {
    return this.reservedSlots;
  }

  /** Iterates every in-use entity in index order without allocating an iterator object. */
  forEach(callback: (entity: Entity) => void): void {
    const entities = this.entities;
    const count = this.numEdicts;
    for (let i = 0; i < count; i += 1) {
      const entity = entities[i];
      if (entity.inUse) {
        callback(entity);
      }
    }
  }

  [Symbol.iterator](): Iterator<Entity> {
    let i = 0;
    return {
      next: () => {
        while (i < this.numEdicts) {
          const value = this.entities[i++];
          if (value.inUse) return { done: false, value };
        }
        return { done: true, value: undefined } as const;
      },
    };
  }

  /** Number of slots after the world kept for clients (edicts 1..maxclients in the original). */
  private reservedSlots = 0;

  /**
   * Keeps slots 1..count for clients, so map entities start after them as in the original
   * and the player is edict 1 (InitGame sets num_edicts to maxclients + 1).
   */
  reserveClientSlots(count: number): void {
    this.reservedSlots = Math.min(count, this.entities.length - 1);
    this.numEdicts = Math.max(this.numEdicts, this.reservedSlots + 1);
  }

  /** The lowest free client slot, or undefined if none is reserved or all are taken. */
  spawnClient(): Entity | undefined {
    for (let i = 1; i <= this.reservedSlots; i += 1) {
      const entity = this.entities[i];
      if (!entity.inUse) {
        entity.reset();
        entity.inUse = true;
        return entity;
      }
    }
    return undefined;
  }

  /** G_Spawn. */
  spawn(): Entity {
    let i = this.reservedSlots + 1;
    for (; i < this.numEdicts; i += 1) {
      const e = this.entities[i];
      // the first couple seconds of server time can involve a lot of
      // freeing and allocating, so relax the replacement policy (gtime_t is whole milliseconds)
      if (!e.inUse && (e.freetime < 2 || (this.classic321
        ? Math.fround(Math.fround(this.now) - Math.fround(e.freetime)) > 0.5
        : Math.round((this.now - e.freetime) * 1000) > 500))) {
        return this.initEdict(e);
      }
    }
    if (i >= this.entities.length) {
      throw new Error('No free entities available');
    }
    this.numEdicts += 1;
    this.highWater = Math.max(this.highWater, this.numEdicts);
    return this.initEdict(this.entities[i]);
  }

  /**
   * G_InitEdict. It clears nothing: G_FreeEdict cleared the slot when it was freed, so what was
   * written to it since (SpawnEntities' RF_IR_VISIBLE on an entity its spawn function freed) is
   * still there for the next entity to take the slot.
   */
  private initEdict(e: Entity): Entity {
    if (e.nextthink) e.nextthink = 0;
    e.inUse = true;
    e.classname = 'noclass';
    e.gravity = 1;
    e.gravityVector = { x: 0, y: 0, z: -1 };
    return e;
  }

  /** G_FreeEdict: out of use at once; the entity's fields are cleared and its free time kept. */
  deferFree(entity: Entity): void {
    this.freeImmediate(entity);
  }

  freeImmediate(entity: Entity): void {
    if (entity.index === WORLD_INDEX) {
      throw new Error('Cannot free world entity');
    }
    if (!entity.inUse) {
      return;
    }
    // spawn_count is the slot's: how many times it has been freed (G_FreeEdict)
    const spawnCount = entity.spawn_count + 1;
    entity.reset();
    entity.spawn_count = spawnCount;
    entity.classname = 'freed';
    entity.freetime = this.now;
  }

  /** Kept for callers from when frees were deferred to the end of a frame. */
  flushFreeList(): void {}

  createSnapshot(): EntityPoolSnapshot {
    const activeOrder = Array.from(this, (entity) => entity.index);
    const freeTimes: [number, number, number][] = [];
    for (let i = 1; i < this.numEdicts; i += 1) {
      const e = this.entities[i];
      if (!e.inUse && (e.freetime || e.spawn_count)) freeTimes.push([i, e.freetime, e.spawn_count]);
    }
    return { capacity: this.entities.length, activeOrder, numEdicts: this.numEdicts, freeTimes };
  }

  /** Throws unless restore() can take the snapshot; changes nothing. */
  validate(snapshot: EntityPoolSnapshot): void {
    if (snapshot.capacity !== this.entities.length) {
      throw new Error(`Snapshot capacity ${snapshot.capacity} does not match pool capacity ${this.entities.length}`);
    }

    const seen = new Set<number>();
    for (const index of snapshot.activeOrder) {
      if (index < 0 || index >= this.entities.length) {
        throw new Error(`Invalid entity index ${index} in activeOrder`);
      }
      if (seen.has(index)) {
        throw new Error(`Duplicate entity index ${index} in snapshot`);
      }
      seen.add(index);
    }
    if (!seen.has(WORLD_INDEX)) {
      throw new Error('Snapshot must include the world entity as active');
    }
    const { numEdicts = 0 } = snapshot;
    if (!Number.isInteger(numEdicts) || numEdicts < 0 || numEdicts > this.entities.length) {
      throw new Error(`Invalid numEdicts ${numEdicts} in snapshot`);
    }
    for (const [index] of snapshot.freeTimes ?? []) {
      if (!this.entities[index] || index === WORLD_INDEX || seen.has(index)) {
        throw new Error(`Invalid entity index ${index} in freeTimes`);
      }
    }
  }

  restore(snapshot: EntityPoolSnapshot): void {
    this.validate(snapshot);

    let top = this.reservedSlots + 1;
    for (const index of snapshot.activeOrder) top = Math.max(top, index + 1);
    const numEdicts = Math.max(top, snapshot.numEdicts ?? 0);
    // slots this pool has never handed out, and the save does not use, are still as constructed
    this.highWater = Math.max(this.highWater, this.numEdicts, numEdicts);
    // a free slot above numEdicts is written below, so the next restore must reset it too
    for (const [index] of snapshot.freeTimes ?? []) this.highWater = Math.max(this.highWater, index + 1);
    for (let i = 0; i < this.highWater; i += 1) {
      this.entities[i].reset();
      this.entities[i].freetime = 0;
    }
    for (const index of snapshot.activeOrder) this.entities[index].inUse = true;
    for (const [index, time, spawnCount] of snapshot.freeTimes ?? []) {
      this.entities[index].spawn_count = spawnCount ?? 0;
      this.entities[index].freetime = time;
      this.entities[index].classname = 'freed';
    }
    this.numEdicts = numEdicts;
  }

  /**
   * What a save leaves out of free slots, for an in-memory snapshot (SpawnEntities' RF_IR_VISIBLE
   * on an entity it freed, say). `missing` collects behaviours that could not be named.
   */
  snapshotFreed(missing: Set<string>): FreedSlotsSnapshot {
    const out: [number, [string, SaveValue | undefined][]][] = [];
    const base = cleared();
    for (let i = 1; i < this.numEdicts; i += 1) {
      const entity = this.entities[i] as unknown as Record<string, unknown>;
      if (entity.inUse) continue;
      const changed: [string, SaveValue | undefined][] = [];
      for (const name of Object.keys(entity)) {
        const value = entity[name];
        if (POOL_FIELDS.has(name) || Object.is(value, base[name])) continue;
        const encoded = encodeValue(value, missing, `freed.${name}`);
        if (value !== null && typeof value === 'object' && JSON.stringify(encoded) === JSON.stringify(encodeValue(base[name], missing, name))) continue;
        changed.push([name, encoded]);
      }
      if (changed.length) out.push([i, changed]);
    }
    return out;
  }

  /** Puts snapshotFreed() back, after restore(): every other free slot is left cleared. */
  restoreFreed(snapshot: FreedSlotsSnapshot, sys: EntitySystem, lookup: (index: number) => Entity | null): void {
    const saved = new Map(snapshot);
    const base = cleared();
    for (let i = 1; i < this.highWater; i += 1) {
      const entity = this.entities[i] as unknown as Record<string, unknown>;
      if (entity.inUse) continue;
      // what reset() does not clear may be left from the run being thrown away
      for (const name of Object.keys(entity)) {
        const value = base[name];
        // (its vectors and records are cleared by reset())
        if (!POOL_FIELDS.has(name) && (value === null || typeof value !== 'object')) entity[name] = value;
      }
      for (const [name, value] of saved.get(i) ?? []) entity[name] = value === undefined ? undefined : decodeValue(value, sys, lookup);
    }
  }
}

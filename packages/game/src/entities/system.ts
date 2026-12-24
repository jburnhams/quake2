import type { Vec3 } from '@quake2ts/shared';
import { createRandomGenerator, scaleVec3, RandomGenerator } from '@quake2ts/shared';
import { T_Damage, type Damageable } from '../combat/damage.js';
import { DamageMod } from '../combat/damageMods.js';
import { DamageFlags } from '../combat/damageFlags.js';
import { SV_Physics_Toss } from '../physics/toss.js';
import { physicsStep } from '../physics/step.js';
import { carryLeap } from '../ai/smart.js';
import { GameImports, GameEngine, TraceFunction, PointContentsFunction, MulticastType } from '../imports.js';
import {
  DeadFlag,
  ENTITY_FIELD_METADATA,
  Entity,
  MoveType,
  ServerFlags,
  EntityFlags,
  type EntityFieldDescriptor,
  Solid,
  FL_NOTARGET
} from './entity.js';
import { setClassicAngles } from '../fvec.js';
import { EntityPool, type EntityPoolSnapshot, type FreedSlotsSnapshot } from './pool.js';
import type { ThinkScheduleEntry } from './thinkScheduler.js';
import { getClipMask, physicsPusher } from '../physics/pusher.js';
import { M_CheckGround, SPAWNFLAG_MONSTER_DEAD } from '../ai/monsterStart.js';
import { G_MonsterKilled } from '../ai/monsterPain.js';
import { AIFlags } from '../ai/constants.js';
import { lengthVec3, subtractVec3, ServerCommand, RenderFx } from '@quake2ts/shared';
import type { AnyCallback, CallbackRegistry } from './callbacks.js';
import { decodeValue, encodeValue, type SaveValue } from '../save/codec.js';
import type { TargetAwarenessState } from '../ai/targeting.js';
import { ID_AI_SENSES, type AiSenses } from '../ai/constants.js';
import type { SpawnFunction, SpawnRegistry } from './spawn.js';
import type { ItemDef } from '../items/itemlist.js';
import { SpatialGrid, type SpatialGridSnapshot } from './spatial.js';
import { ScriptHookRegistry } from '../scripting/hooks.js';
import { bound, saveableState, saveableStates } from '../save/saveable.js';

interface Bounds {
  min: Vec3;
  max: Vec3;
}

function computeBounds(entity: Entity): Bounds {
  return {
    min: {
      x: entity.origin.x + entity.mins.x,
      y: entity.origin.y + entity.mins.y,
      z: entity.origin.z + entity.mins.z,
    },
    max: {
      x: entity.origin.x + entity.maxs.x,
      y: entity.origin.y + entity.maxs.y,
      z: entity.origin.z + entity.maxs.z,
    },
  };
}

function boundsIntersect(a: Bounds, b: Bounds): boolean {
  return !(
    a.min.x > b.max.x ||
    a.max.x < b.min.x ||
    a.min.y > b.max.y ||
    a.max.y < b.min.y ||
    a.min.z > b.max.z ||
    a.max.z < b.min.z
  );
}

type SerializableVec3 = readonly [number, number, number];

type SerializableInventory = Record<string, number>;

type SerializableEntityFieldValue =
  | number
  | string
  | boolean
  | null
  | SerializableVec3
  | SerializableInventory;

type SerializableFieldName = (typeof ENTITY_FIELD_METADATA)[number]['name'];
type SerializableFieldDescriptor = EntityFieldDescriptor<SerializableFieldName>;

const SERIALIZABLE_FIELDS = ENTITY_FIELD_METADATA.filter(
  (field) => field.save || field.type === 'callback',
) as SerializableFieldDescriptor[];
const UNSAVED_KEYS = new Set<string>([
  ...SERIALIZABLE_FIELDS.filter((f) => f.type !== 'callback').map((f) => f.name),
  // set by the pool and by linking
  'index', 'inUse', 'linkPrevious', 'linkNext',
]);
const DESCRIPTORS = new Map(SERIALIZABLE_FIELDS.map((descriptor) => [descriptor.name, descriptor]));

export interface SerializedEntityState {
  readonly index: number;
  readonly fields: Partial<Record<SerializableFieldName, SerializableEntityFieldValue>>;
  /** Every other field of the entity (absent in saves before version 3). */
  readonly extra?: Record<string, SaveValue>;
}

export interface SerializedTargetAwareness {
  readonly frameNumber: number;
  readonly sightEntityIndex: number | null;
  readonly sightEntityFrame: number;
  readonly soundEntityIndex: number | null;
  readonly soundEntityFrame: number;
  readonly sound2EntityIndex: number | null;
  readonly sound2EntityFrame: number;
  readonly sightClientIndex: number | null;
}

export interface EntitySystemSnapshot {
  readonly timeSeconds: number;
  readonly pool: EntityPoolSnapshot;
  readonly entities: SerializedEntityState[];
  readonly thinks: ThinkScheduleEntry[];
  readonly awareness: SerializedTargetAwareness;
  readonly crossLevelFlags: number;
  readonly crossUnitFlags: number;
  readonly levelGravity?: number;
  /** Per-game module state (saveableMap). */
  readonly modules?: Record<string, SaveValue>;
  readonly level: LevelState;
}

export interface EntityOrderSnapshot {
  readonly linked: readonly number[];
  readonly targets: readonly (readonly [string, readonly number[]])[];
  readonly sounds: readonly (readonly [number, string])[];
  /** level.current_entity's slot. */
  readonly current: number | null;
  /** The fallback grid's cells in order, null while findInBox has not needed it. */
  readonly grid: SpatialGridSnapshot | null;
  /** What was written to free slots after they were cleared: G_InitEdict leaves it for the next entity. */
  readonly freed: FreedSlotsSnapshot;
}

/** Level fields set where they are used rather than declared on LevelState. */
interface LevelExtras {
  mapname?: string;
  total_monsters?: number;
  killed_monsters?: number;
  disguise_violation_time?: number;
  disguise_violator?: Entity | null;
}

const LEVEL_NUMBERS = ['total_monsters', 'killed_monsters', 'disguise_violation_time'] as const;

// Kept with the module state rather than in the save's `level`: a build from before these were saved
// rejects a level with keys it does not know (they change its checksum), but passes modules through.
saveableState({
  name: 'levelExtras',
  get: (sys) => {
    const level = sys.level as LevelState & LevelExtras;
    const out: Record<string, unknown> = {};
    for (const name of ['mapname', ...LEVEL_NUMBERS] as const) if (level[name] !== undefined) out[name] = level[name];
    if (level.disguise_violator) out.disguise_violator = level.disguise_violator;
    if (level.health_bar_entities.some(Boolean)) out.health_bar_entities = level.health_bar_entities;
    return out;
  },
  // runs after restore has replaced the pool, so a malformed value is skipped rather than thrown on
  set: (sys, value) => {
    const saved = (value ?? {}) as Record<string, unknown>;
    const level = sys.level as LevelState & LevelExtras;
    if (typeof saved.mapname === 'string') level.mapname = saved.mapname;
    for (const name of LEVEL_NUMBERS) if (typeof saved[name] === 'number') level[name] = saved[name];
    if (saved.disguise_violator instanceof Entity) level.disguise_violator = saved.disguise_violator;
    const bars = saved.health_bar_entities;
    if (Array.isArray(bars)) level.health_bar_entities = bars.map((e) => (e instanceof Entity ? e : null));
  },
});

export interface LevelState {
  next_auto_save: number;
  health_bar_entities: (Entity | null)[];
  intermission_angle: Vec3;
  intermission_origin: Vec3;
  helpmessage1: string;
  helpmessage2: string;
  help1changed: number;
  help2changed: number;
  mapname?: string; // Added mapname
  /** level.total_secrets, found_secrets, total_goals, found_goals */
  total_secrets?: number;
  found_secrets?: number;
  total_goals?: number;
  found_goals?: number;
  /** The intermission (player/intermission.ts): when it began (0 for none), whether the next frame
   * leaves the level, the map it leaves for, and whether it ends a unit. */
  intermissiontime?: number;
  exitintermission?: boolean;
  changemap?: string | null;
  intermission_eou?: boolean;
  level_intermission_set?: boolean;
}


function serializeVec3(vec: Vec3 | undefined): SerializableVec3 {
  if (!vec) {
      return [0, 0, 0];
  }
  return [vec.x, vec.y, vec.z];
}

function deserializeVec3(value: SerializableEntityFieldValue): Vec3 {
  const vec = value as SerializableVec3;
  if (!Array.isArray(vec) || vec.length !== 3) {
    throw new Error('Invalid vec3 serialization');
  }
  const [x, y, z] = vec;
  return { x, y, z };
}

function assignField(entity: Entity, name: SerializableFieldName, value: Entity[SerializableFieldName]): void {
  (entity as Record<SerializableFieldName, Entity[SerializableFieldName]>)[name] = value;
}

function serializeInventory(inventory: Record<string, number>): SerializableInventory {
  return { ...inventory };
}

function deserializeInventory(value: SerializableEntityFieldValue): Record<string, number> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid inventory serialization');
  }

  const parsed: Record<string, number> = {};
  for (const [key, entry] of Object.entries(value)) {
    parsed[key] = Number(entry);
  }
  return parsed;
}

interface ExtendedTargetAwarenessState extends TargetAwarenessState {
  activePlayers: Entity[];
  monsterAlertedByPlayers(monster: Entity): Entity | null;
  soundClient(): Entity | null;
}

/** Allowance for float rounding when comparing a nextthink with level time. */
const THINK_TIME_EPSILON = 1e-4;

// The time fields the v321 paths use that 3.21 holds as floats (edict_t's, monsterinfo's, gclient_t's).
const ENTITY_TIMERS_321 = [
  'nextthink', 'freetime', 'timestamp', 'touch_debounce_time', 'pain_debounce_time', 'damage_debounce_time',
  'fly_sound_debounce_time', 'last_move_time', 'powerarmor_time', 'teleport_time', 'air_finished',
  'attack_finished_time', 'pain_finished_time', 'search_time', 'trail_time',
] as const;
const MONSTER_TIMERS_321 = [
  'pausetime', 'attack_finished', 'search_time', 'trail_time', 'idle_time',
  // the port's own stand-ins for 3.21's one-think-per-frame
  'next_move_time',
] as const;
const CLIENT_TIMERS_321 = [
  'next_drown_time', 'respawn_time', 'pickup_msg_time', 'bobtime', 'v_dmg_time', 'fall_time', 'air_finished',
  'anim_time', 'weapon_think_time', 'grenade_time',
] as const;

function roundFields(target: object, names: readonly string[]): void {
  const fields = target as Record<string, unknown>;
  for (const name of names) {
    const value = fields[name];
    if (typeof value === 'number' && value !== 0) fields[name] = Math.fround(value);
  }
}

/** Stores the timers set since the last frame as 3.21's float fields would have held them. */
function roundTimers321(entity: Entity): void {
  roundFields(entity, ENTITY_TIMERS_321);
  roundFields(entity.monsterinfo, MONSTER_TIMERS_321);
  if (entity.client) roundFields(entity.client, CLIENT_TIMERS_321);
}

export class EntitySystem {
  private readonly pool: EntityPool;
  private readonly targetNameIndex = new Map<string, Set<Entity>>();
  private readonly random: RandomGenerator;
  private readonly callbackToName: Map<AnyCallback, string>;
  private spawnRegistry?: SpawnRegistry;
  private readonly modItems = new Map<string, ItemDef>();
  private currentTimeSeconds = 0;
  /** The host's time before any rounding, so frame lengths stay exact. */
  private hostTimeSeconds = 0;
  private currentDeltaSeconds = 0;
  private frameNumber = 0;

  private spatialGrid: SpatialGrid;
  private spatialGridInUse = false;
  /** Entities linked and not since unlinked or freed: what the grid holds once it is in use. */
  private readonly linkedEntities = new Set<Entity>();

  // We will lazily access this.scriptHooks from _game or via a property if passed.
  // Actually, EntitySystem doesn't own the registry, GameExports does.
  // But GameExports is initialized with EntitySystem, so it's circular.
  // We can add a property that delegates to _game.hooks.
  get scriptHooks(): ScriptHookRegistry | undefined {
      return (this as any)._game?.hooks;
  }

  readonly targetAwareness: ExtendedTargetAwarenessState;

  // Persistent state for cross-level logic
  crossLevelFlags: number = 0;
  crossUnitFlags: number = 0;

  public level: LevelState;

  get rng() {
    return this.random;
  }

  setSpawnRegistry(registry: SpawnRegistry): void {
    this.spawnRegistry = registry;
  }

  registerEntityClass(classname: string, factory: SpawnFunction): void {
    this.spawnRegistry?.register(classname, factory);
  }

  getSpawnFunction(classname: string): SpawnFunction | undefined {
    return this.spawnRegistry?.get(classname);
  }

  registerModItem(item: ItemDef): void {
    if (item.classname) {
      this.modItems.set(item.classname, item);
    }
  }

  getModItem(classname: string): ItemDef | undefined {
    return this.modItems.get(classname);
  }

  readonly engine: GameEngine;
  readonly imports: GameImports;
  private readonly gravity: Vec3;
  readonly deathmatch: boolean;
  readonly skill: number;
  readonly coop: boolean;
  readonly ruleset: 'rerelease' | 'v321';
  /** The numbers monsters see and hear by (id's unless a lab changes them). */
  aiSenses: AiSenses = { ...ID_AI_SENSES };
  /** This port's smarter monsters (ai/smart.ts); false is id's behaviour. */
  smartMonsters = false;
  /** The level's movement map for smart monsters (ai/navGraph.ts), when the host has one. */
  navGraph: import('../ai/navGraph.js').NavGraph | null = null;
  /** Monster skills (ai/traits.ts), given to monsters as they start. */
  monsterSkills: import('../ai/traits.js').SkillSettings | null = null;
  /** ai_movement_disabled: monsters turn but never step. */
  aiMovementDisabled = false;
  /** ai_damage_scale: damage to a monster is multiplied by this whole number. */
  aiDamageScale = 1;
  /** g_damage_scale: damage to anything else (the player) is multiplied by this whole number. */
  damageScale = 1;
  /** game.spawnpoint: the targetname of the info_player_start the level was entered by ("" for none). */
  spawnpoint = '';

  get trace(): TraceFunction {
    return this.imports.trace;
  }

  get traceModel() {
    return this.imports.traceModel;
  }

  get pointcontents(): PointContentsFunction {
    return this.imports.pointcontents;
  }

  /** gi.inPVS, or true when the engine gives none. */
  inPVS(p1: Vec3, p2: Vec3): boolean {
    return this.imports.inPVS ? this.imports.inPVS(p1, p2) : true;
  }

  /** gi.inPHS, or true when the engine gives none. */
  inPHS(p1: Vec3, p2: Vec3): boolean {
    return this.imports.inPHS ? this.imports.inPHS(p1, p2) : true;
  }

  /** gi.AreasConnected (by world points), or true when the engine gives none. */
  areasConnected(p1: Vec3, p2: Vec3): boolean {
    return this.imports.areasConnected ? this.imports.areasConnected(p1, p2) : true;
  }

  get areaEdicts() {
      return this.imports.areaEdicts;
  }

  get game(): any {
      return (this as any)._game;
  }

  /** game.maxclients: the client slots the server reserved (32 when it reserved none, as in unit tests). */
  get maxClients(): number {
    return this.clientSlots || 32;
  }

  get entities(): ArrayLike<Entity | null> {
    // This is a rough approximation to allow index-based access like g_edicts
    // for legacy code ports. It's not efficient.
    const arr: (Entity | null)[] = new Array(this.pool.capacity + 1).fill(null);
    for (const ent of this.pool) {
      if (ent.index >= 0 && ent.index < arr.length) {
        arr[ent.index] = ent;
      }
    }
    return arr;
  }

  get deltaSeconds(): number {
      return this.currentDeltaSeconds;
  }

  constructor(
    engine: GameEngine,
    imports?: Partial<GameImports>,
    gravity?: Vec3,
    maxEntities?: number,
    callbackRegistry?: CallbackRegistry,
    deathmatch?: boolean,
    skill?: number,
    random?: RandomGenerator,
    coop?: boolean,
    readonly friendlyFire: boolean = false,
    ruleset: 'rerelease' | 'v321' = 'rerelease'
  ) {
    this.pool = new EntityPool(maxEntities);
    this.engine = engine;
    this.deathmatch = deathmatch ?? false;
    this.coop = coop ?? false;
    this.skill = skill ?? 1; // Default to medium
    this.ruleset = ruleset;
    this.pool.classic321 = ruleset === 'v321';
    setClassicAngles(ruleset === 'v321');
    if (ruleset === 'v321') {
      // 3.21 g_ai.c infront(): dot > 0.3 for all monsters (no ambush special-case, no -0.3 shoulder vision)
      this.aiSenses = { ...ID_AI_SENSES, frontDot: 0.3, ambushFrontDot: 0.3 };
    }
    this.random = random ?? createRandomGenerator();
    this.spatialGrid = new SpatialGrid();

    // Default imports
    const defaultImports: GameImports = {
      trace: () => ({
        allsolid: false,
        startsolid: false,
        fraction: 1,
        endpos: { x: 0, y: 0, z: 0 },
        plane: null,
        surfaceFlags: 0,
        contents: 0,
        ent: null,
      }),
      pointcontents: () => 0,
      linkentity: (ent) => {
        ent.size = {
          x: Math.fround(ent.maxs.x - ent.mins.x),
          y: Math.fround(ent.maxs.y - ent.mins.y),
          z: Math.fround(ent.maxs.z - ent.mins.z),
        };
        ent.absmin = {
          x: Math.fround(ent.origin.x + ent.mins.x),
          y: Math.fround(ent.origin.y + ent.mins.y),
          z: Math.fround(ent.origin.z + ent.mins.z),
        };
        ent.absmax = {
          x: Math.fround(ent.origin.x + ent.maxs.x),
          y: Math.fround(ent.origin.y + ent.maxs.y),
          z: Math.fround(ent.origin.z + ent.maxs.z),
        };
      },
      areaEdicts: () => null, // Default to null to signal fallback
      multicast: () => {},
      unicast: () => {},
      configstring: () => {},
      serverCommand: () => {},
      setLagCompensation: () => {},
    };

    // Merge defaults with provided imports
    this.imports = { ...defaultImports, ...imports };

    // Wrap linkentity to update spatial grid
    const originalLinkEntity = this.imports.linkentity;
    this.imports.linkentity = (ent: Entity) => {
        if (originalLinkEntity) {
             originalLinkEntity(ent);
        } else {
             // Fallback logic if original didn't exist (but defaultImports ensures it does)
             ent.absmin = {
                x: Math.fround(ent.origin.x + ent.mins.x),
                y: Math.fround(ent.origin.y + ent.mins.y),
                z: Math.fround(ent.origin.z + ent.mins.z),
              };
              ent.absmax = {
                x: Math.fround(ent.origin.x + ent.maxs.x),
                y: Math.fround(ent.origin.y + ent.maxs.y),
                z: Math.fround(ent.origin.z + ent.maxs.z),
              };
        }
        // The local grid only serves findInBox when the host has no area query of its own,
        // so it is kept up to date only once findInBox has needed it.
        this.linkedEntities.add(ent);
        if (this.spatialGridInUse) this.spatialGrid.update(ent);
    };

    this.gravity = gravity || { x: 0, y: 0, z: 0 };
    this.callbackToName = new Map<AnyCallback, string>();
    if (callbackRegistry) {
      for (const [name, fn] of callbackRegistry.entries()) {
        this.callbackToName.set(fn, name);
      }
    }

    this.targetAwareness = {
      timeSeconds: 0,
      frameNumber: 0,
      sightEntity: null,
      sightEntityFrame: 0,
      soundEntity: null,
      soundEntityFrame: 0,
      sound2Entity: null,
      sound2EntityFrame: 0,
      sightClient: null,
      activePlayers: [],
      monsterAlertedByPlayers: (monster: Entity) => null, // Default implementation
      soundClient: () => null // Default implementation
    };

    this.level = {
      next_auto_save: 0,
      health_bar_entities: [null, null, null, null],
      intermission_angle: { x: 0, y: 0, z: 0 },
      intermission_origin: { x: 0, y: 0, z: 0 },
      helpmessage1: "",
      helpmessage2: "",
      help1changed: 0,
      help2changed: 0,
      total_secrets: 0,
      found_secrets: 0,
      total_goals: 0,
      found_goals: 0,
    };
  }

  get world(): Entity {
    return this.pool.world;
  }

  get activeCount(): number {
    return this.pool.activeCount;
  }

  get timeSeconds(): number {
    return this.currentTimeSeconds;
  }

  forEachEntity(callback: (entity: Entity) => void): void {
    this.pool.forEach((entity) => {
      if (!entity.freePending) {
        callback(entity);
      }
    });
  }

  find(predicate: (entity: Entity) => boolean): Entity | undefined {
    for (const entity of this.pool) {
      if (predicate(entity)) {
        return entity;
      }
    }
    return undefined;
  }

  getByIndex(index: number): Entity | undefined {
    return this.pool.getByIndex(index);
  }

  /** See EntityPool.reserveClientSlots. */
  reserveClientSlots(count: number): void {
    this.pool.reserveClientSlots(count);
    this.clientSlots = count;
  }

  /** maxclients: the slots reserveClientSlots kept for clients. */
  clientSlots = 0;
  /** BODY_QUEUE_SIZE once InitBodyQue has run: those slots after the clients are never freed. */
  bodyQueueSize = 0;

  /** G_FreeEdict refuses the clients' and the body queue's slots (it unlinks them and stops). */
  private isSpecialSlot(entity: Entity): boolean {
    return entity.index <= this.clientSlots + this.bodyQueueSize;
  }

  /** An entity in the lowest free client slot, or an ordinary one if no slots are reserved. */
  spawnClient(): Entity {
    const ent = this.pool.spawnClient();
    if (!ent) return this.spawn();
    this.scriptHooks?.onEntitySpawn?.(ent);
    return ent;
  }

  spawn(): Entity {
    const ent = this.pool.spawn();
    this.scriptHooks?.onEntitySpawn?.(ent);
    return ent;
  }

  free(entity: Entity): void {
    this.scriptHooks?.onEntityRemove?.(entity);
    this.unregisterTarget(entity);
    this.spatialGrid.remove(entity);
    this.linkedEntities.delete(entity);
    this.imports.unlinkentity?.(entity);
    if (this.isSpecialSlot(entity)) return;
    this.pool.deferFree(entity);
  }

  freeImmediate(entity: Entity): void {
    this.unregisterTarget(entity);
    this.spatialGrid.remove(entity);
    this.linkedEntities.delete(entity);
    this.imports.unlinkentity?.(entity);
    if (this.isSpecialSlot(entity)) return;
    this.pool.freeImmediate(entity);
  }

  sound(entity: Entity, channel: number, sound: string, volume: number, attenuation: number, timeofs: number): void {
    this.engine.sound?.(entity, channel, sound, volume, attenuation, timeofs);
  }

  /**
   * gi.positioned_sound: a sound at a fixed point, on `entity`'s channel (a brush model's middle, where
   * an object went into water). Played on the entity where the host has no positioned sound.
   */
  positionedSound(origin: Vec3, entity: Entity, channel: number, sound: string, volume: number, attenuation: number, timeofs: number): void {
    const play = this.imports.positioned_sound;
    if (!play) {
      this.sound(entity, channel, sound, volume, attenuation, timeofs);
      return;
    }
    play({ ...origin }, entity, channel, this.soundIndex(sound), volume, attenuation, timeofs);
  }

  /**
   * gi.local_sound: a sound only `target` hears, on `entity` (or at `origin`). Played as an ordinary
   * sound where the host has no local sound, which in single player is what the one client hears.
   */
  localSound(target: Entity, origin: Vec3 | null, entity: Entity, channel: number, sound: string, volume: number, attenuation: number, timeofs: number): void {
    const play = this.engine.localSound;
    if (!play) {
      this.sound(entity, channel, sound, volume, attenuation, timeofs);
      return;
    }
    play(target, origin ? { ...origin } : null, entity, channel, sound, volume, attenuation, timeofs);
  }

  soundIndex(sound: string): number {
    const index = this.engine.soundIndex?.(sound) || 0;
    if (index) this.soundNames.set(index, sound);
    return index;
  }

  /** The sounds soundIndex has given out, by index (gi.sound takes the index; the port's engine the name). */
  private readonly soundNames = new Map<number, string>();

  /** gi.sound with a CS_SOUNDS index from soundIndex. */
  soundByIndex(entity: Entity, channel: number, index: number, volume: number, attenuation: number, timeofs: number): void {
    const name = this.soundNames.get(index);
    if (name) this.sound(entity, channel, name, volume, attenuation, timeofs);
  }

  /**
   * G_PrintActivationMessage: an entity's message, centre-printed to the player that set it off,
   * with its noise (misc/talk1.wav unless it has its own, none if noise_index is -1).
   */
  printActivationMessage(entity: Entity, activator: Entity | null): void {
    if (!entity.message || !activator || activator.svflags & ServerFlags.Monster) return;
    this.engine.centerprintf?.(activator, entity.message);
    if (entity.noise_index >= 0) {
      if (entity.noise_index) this.soundByIndex(activator, 0, entity.noise_index, 1, 1, 0);
      else this.sound(activator, 0, 'misc/talk1.wav', 1, 1, 0);
    }
  }

  configStringIndex(str: string): number {
      // Not typically exposed by engine directly like soundIndex/modelIndex
      // But maybe configString lookup is possible if we track it?
      // Or engine.configStringIndex?
      // If the engine interface doesn't have it, we might need to rely on cached values or assume 0.
      // For now, let's assume engine might provide it or return 0.
      return (this.engine as any).configStringIndex?.(str) || 0;
  }

  modelIndex(model: string): number {
    return this.engine.modelIndex?.(model) || 0;
  }

  /** gi.imageindex. */
  imageIndex(image: string): number {
    return this.engine.imageIndex?.(image) || 0;
  }

  linkentity(ent: Entity): void {
    this.imports.linkentity(ent);
  }

  /** gi.setmodel: the host fills in a submodel's bounds; without one, only modelindex is set. */
  setModel(ent: Entity, name: string): void {
    ent.model = name;
    if (this.imports.setmodel) {
      this.imports.setmodel(ent, name);
    } else {
      ent.modelindex = this.modelIndex(name);
    }
  }

  link(ent: Entity): void {
    this.linkentity(ent);
  }

  /** gi.unlinkentity: out of the local spatial grid and the server's collision world. */
  unlink(ent: Entity): void {
    this.spatialGrid.remove(ent);
    this.linkedEntities.delete(ent);
    this.imports.unlinkentity?.(ent);
  }

  multicast(origin: Vec3, type: MulticastType, ServerCommand: ServerCommand, ...args: any[]): void {
    this.imports.multicast(origin, type, ServerCommand, ...args);
  }

  unicast(ent: Entity, reliable: boolean, event: ServerCommand, ...args: any[]): void {
    this.imports.unicast(ent, reliable, event, ...args);
  }

  /** Sets ent.nextthink; G_RunFrame runs the think when level time reaches it. */
  scheduleThink(entity: Entity, nextThinkSeconds: number): void {
    entity.nextthink = nextThinkSeconds;
  }

  /** gi.frame_time_s: the length of a frame, 1/40 s before the first frame has run (spawn time). */
  /** level.gravity: the strength of the world's pull (sv_gravity). */
  get levelGravity(): number {
    return -this.gravity.z || 0;
  }

  /** Set level gravity from worldspawn's `gravity` key (sv_gravity). */
  setGravity(g: number): void {
    (this.gravity as { z: number }).z = -g;
  }

  get frameTimeSeconds(): number {
    return this.currentDeltaSeconds || 0.025;
  }

  /** level.current_entity: the entity G_RunFrame is running, or null outside the loop. */
  currentEntity: Entity | null = null;

  get capacity(): number {
    return this.pool.capacity;
  }

  /** globals.num_edicts: one past the highest entity slot ever handed out. */
  get numEdicts(): number {
    return this.pool.count;
  }

  /** Whether the entity is linked into the world (gi.linkentity and not since unlinked). */
  isLinked(ent: Entity): boolean {
    return this.linkedEntities.has(ent);
  }

  /**
   * SV_RunThink: runs the entity's think if its nextthink has come, and says whether it
   * did not (so callers can carry on). Times are float seconds here, so "has come" allows
   * for the rounding of sums like 0.1 + 0.2.
   */
  runThink(ent: Entity): boolean {
    const thinktime = ent.nextthink;
    if (thinktime <= 0) return true;
    // SV_RunThink allows 0.001 in 3.21
    const late = this.ruleset === 'v321'
      ? Math.fround(thinktime) > this.currentTimeSeconds + 0.001
      : thinktime > this.currentTimeSeconds + THINK_TIME_EPSILON;
    if (late) return true;
    ent.nextthink = 0;
    ent.think?.(ent, this);
    return false;
  }

  /**
   * G_TouchTriggers: calls the touch function of every trigger the entity's box is in.
   * Dead players and monsters don't set triggers off.
   */
  touchTriggers(ent: Entity): void {
    if ((ent.client || ent.svflags & ServerFlags.Monster) && ent.health <= 0) return;
    for (const hit of this.findInBox(ent.absmin, ent.absmax)) {
      if (hit === ent || hit.solid !== Solid.Trigger || !hit.touch) continue;
      if (!hit.inUse || hit.freePending) continue;
      if (
        ent.absmin.x > hit.absmax.x || ent.absmax.x < hit.absmin.x ||
        ent.absmin.y > hit.absmax.y || ent.absmax.y < hit.absmin.y ||
        ent.absmin.z > hit.absmax.z || ent.absmax.z < hit.absmin.z
      )
        continue;
      hit.touch(hit, ent, null, null, true);
    }
  }

  beginFrame(timeSeconds: number): void {
    setClassicAngles(this.ruleset === 'v321');
    // id's frame time is a gtime_t: whole milliseconds. The raw difference of two float seconds is
    // 0.02500000000000213 at some times, which made M_MonsterDodge's `eta < FRAME_TIME_MS` true for a 25 ms eta.
    this.currentDeltaSeconds = Math.round((timeSeconds - this.hostTimeSeconds) * 1000) / 1000;
    this.hostTimeSeconds = timeSeconds;
    // 3.21 keeps level.time and every timer in a float (g_local.h); the port's doubles differ on exact
    // boundaries (`level.time > x + 0.1`) from the start, and by whole frames after hours in one map.
    // The timers listed above are rounded here, once a frame, so a read in the frame that wrote one still
    // sees the double (runThink rounds its own).
    if (this.ruleset === 'v321') {
      timeSeconds = Math.fround(timeSeconds);
      this.pool.forEach(roundTimers321);
    }
    this.currentTimeSeconds = timeSeconds;
    this.pool.now = timeSeconds;
    this.frameNumber++;
    this.targetAwareness.timeSeconds = timeSeconds;
    this.targetAwareness.frameNumber = this.frameNumber;

    // Update active players list
    // This is simple: just iterate and check clients.
    this.targetAwareness.activePlayers = [];
    for (let i = 1; i <= this.maxClients; i++) {
        const ent = this.entities[i];
        if (ent && ent.inUse && !ent.freePending && (ent.svflags & ServerFlags.Player) && (ent.flags & FL_NOTARGET) === 0) {
             this.targetAwareness.activePlayers.push(ent);
        }
    }
  }

  finalizeSpawn(entity: Entity): void {
    if (!entity.inUse || entity.freePending) {
      return;
    }
    this.registerTarget(entity);
    // SP_object_repair (g_xatrix_func.cpp) intentionally sets solid=SOLID_BBOX so findradius()
    // discovers it, but never calls gi.linkentity() so monster_fixbot does not collide with it.
    // SP_info_notnull (g_misc.c:528-532 / g_misc.cpp:476-480) sets absmin=absmax=origin and never links.
    if (entity.classname !== 'object_repair' && entity.classname !== 'info_notnull') {
      this.linkentity(entity); // Ensure it's in the spatial grid
    }
  }

  findByClassname(classname: string): Entity[] {
    const matches: Entity[] = [];
    for (const entity of this.pool) {
      if (entity.classname === classname && entity.inUse && !entity.freePending) {
        matches.push(entity);
      }
    }
    return matches;
  }

  findByTargetName(targetname: string): Entity[] {
    const matches = this.targetNameIndex.get(targetname);
    if (!matches) {
      return [];
    }
    return Array.from(matches).filter((entity) => entity.inUse && !entity.freePending);
  }

  findInBox(mins: Vec3, maxs: Vec3): Entity[] {
    const indices = this.imports.areaEdicts(mins, maxs);
    if (indices === null) {
      // No area query from the host: use the local grid, filling it the first time.
      if (!this.spatialGridInUse) {
        this.spatialGridInUse = true;
        for (const entity of this.linkedEntities) this.spatialGrid.update(entity);
      }
      const candidates = this.spatialGrid.query(mins, maxs);
      const results: Entity[] = [];
      const bounds = { min: mins, max: maxs };

      for (const entity of candidates) {
         if (!entity.inUse || entity.freePending || entity.solid === Solid.Not) continue;
         if (boundsIntersect(bounds, computeBounds(entity))) {
            results.push(entity);
         }
      }
      return results;
    }

    const results: Entity[] = [];
    for (const index of indices) {
      const entity = this.pool.getByIndex(index);
      if (entity && entity.inUse && !entity.freePending) {
        results.push(entity);
      }
    }
    return results;
  }

  findByRadius(origin: Vec3, radius: number): Entity[] {
    // Matches C++ findradius (g_utils.cpp): iterates all active edicts with solid != SOLID_NOT
    // (including unlinked entities like object_repair), measuring float32 distance to bbox center.
    const f = Math.fround;
    const rad = f(radius);
    const matches: Entity[] = [];
    this.forEachEntity((entity) => {
      if (entity.solid === Solid.Not) {
        return;
      }
      const dx = f(f(origin.x) - f(f(entity.origin.x) + f(f(f(entity.mins.x) + f(entity.maxs.x)) * 0.5)));
      const dy = f(f(origin.y) - f(f(entity.origin.y) + f(f(f(entity.mins.y) + f(entity.maxs.y)) * 0.5)));
      const dz = f(f(origin.z) - f(f(entity.origin.z) + f(f(f(entity.mins.z) + f(entity.maxs.z)) * 0.5)));
      if (f(Math.sqrt(f(f(dx * dx) + f(dy * dy) + f(dz * dz)))) <= rad) {
        matches.push(entity);
      }
    });
    return matches;
  }

  pickTarget(targetname: string | undefined): Entity | null {
    if (!targetname) {
      return null;
    }
    // G_PickTarget keeps the first MAXCHOICES (8) matches.
    const matches = this.findByTargetName(targetname).slice(0, 8);
    if (matches.length === 0) {
      return null;
    }
    const choice = this.random.randomIndex(matches);
    return matches[choice] ?? null;
  }

  /**
   * G_KillBox (g_utils.cpp): whatever solid and damageable stands in the entity's box takes
   * 100000 damage that nothing protects against (a telefrag). A noclipping entity (a spectator)
   * kills nothing.
   */
  killBox(entity: Entity, fromSpawning = false, mod: DamageMod = DamageMod.TELEFRAG): void {
    if (entity.movetype === MoveType.Noclip) return;

    for (const hit of this.findInBox(entity.absmin, entity.absmax)) {
      if (hit === entity) continue;
      if (!hit.inUse || !hit.takedamage || !hit.solid || hit.solid === Solid.Trigger || hit.solid === Solid.Bsp) continue;
      // [Paril-KEX] players do not telefrag each other while spawning in a coop game where they do not collide
      if (hit.client && fromSpawning && entity.client && this.coop) continue;
      T_Damage(
        hit as unknown as Damageable,
        entity as unknown as Damageable,
        entity as unknown as Damageable,
        { x: 0, y: 0, z: 0 },
        entity.origin,
        { x: 0, y: 0, z: 0 },
        100000,
        0,
        DamageFlags.NO_PROTECTION,
        mod,
        this.timeSeconds,
        undefined,
        undefined,
        this,
      );
    }
  }

  /**
   * G_UseTargets: after its delay (a DelayedUse entity), print the entity's message, remove its
   * killtargets and use its targets.
   */
  useTargets(entity: Entity, activator: Entity | null = null): void {
    if (entity.delay) {
      // create a temp object to fire at a later time
      const delayed = this.spawn();
      delayed.classname = 'DelayedUse';
      delayed.activator = activator;
      delayed.message = entity.message;
      delayed.target = entity.target;
      delayed.killtarget = entity.killtarget;
      delayed.think = delayedUseThink(this);
      this.scheduleThink(delayed, this.currentTimeSeconds + entity.delay);
      return;
    }

    this.printActivationMessage(entity, activator);
    this.useTargetsImmediate(entity, activator);
  }

  /**
   * The entity loop of G_RunFrame (g_main.cpp) with G_RunEntity (g_phys.cpp): every entity
   * in index order runs its physics, and its think from inside that physics, as the
   * original does. Clients move by their usercmds (ClientThink), not here.
   */
  /** Set by the game: ClientBeginServerFrame's per-frame client work. */
  beginClientFrame?: (ent: Entity) => void;
  /** Set by the game: respawn(), for a dead player who pressed a button. */
  respawnClient?: (ent: Entity) => void;

  runFrame(): void {
    const capacity = this.pool.capacity;
    for (let i = 0; i < capacity; i++) {
      const ent = this.pool.getByIndex(i);
      if (!ent || !ent.inUse || ent.freePending) continue;
      this.currentEntity = ent;
      // RF_BEAM entities update their old_origin by hand.
      if (!(ent.renderfx & RenderFx.Beam)) ent.old_origin = { ...ent.origin };
      this.checkGroundMoved(ent);
      if (ent.client) {
        // ClientBeginServerFrame: the weapon steps every frame; the rest of the port's client
        // work is still the player's 10 Hz think.
        this.beginClientFrame?.(ent);
        this.runThink(ent);
        continue;
      }
      this.runEntity(ent);
    }
    // 3.21 leaves level.current_entity on the last edict after G_RunFrame, so a mover that is
    // the last edict starts in the same frame when a client think (a shot, a touch) uses it.
    this.currentEntity = this.ruleset === 'v321' ? (this.pool.getByIndex(this.pool.count - 1) ?? null) : null;
    this.pool.flushFreeList();
  }

  /** G_RunFrame: if the ground entity moved, make sure the entity is still on it. */
  private checkGroundMoved(ent: Entity): void {
    const ground = ent.groundentity;
    if (!ground || ground.linkcount === ent.groundentity_linkcount) return;
    const mask = getClipMask(ent);
    if (!(ent.flags & (EntityFlags.Swim | EntityFlags.Fly)) && ent.svflags & ServerFlags.Monster) {
      ent.groundentity = null;
      M_CheckGround(ent, mask, this);
      return;
    }
    // If it's still 1 point below us, we're good.
    const below = {
      x: ent.origin.x + ent.gravityVector.x,
      y: ent.origin.y + ent.gravityVector.y,
      z: ent.origin.z + ent.gravityVector.z,
    };
    const tr = this.trace(ent.origin, ent.mins, ent.maxs, below, ent, mask);
    if (tr.startsolid || tr.allsolid || tr.ent !== ground) ent.groundentity = null;
    else ent.groundentity_linkcount = ground.linkcount;
  }

  /** G_RunEntity: one entity's physics for this frame, by its movetype. */
  private runEntity(ent: Entity): void {
    // PGM: a stepping monster's origin before it moves, put back below if the move left it in a solid (ROGUE / rerelease only; absent in 1998 v3.21 g_phys.c)
    const previousOrigin = this.ruleset !== 'v321' && ent.movetype === MoveType.Step ? { ...ent.origin } : null;

    ent.prethink?.(ent, this);

    const frametime = this.currentDeltaSeconds;

    switch (ent.movetype) {
      case MoveType.Push:
      case MoveType.Stop:
        physicsPusher(ent, this);
        break;
      case MoveType.None:
        this.runThink(ent);
        break;
      case MoveType.Noclip:
        // SV_Physics_Noclip
        if (this.runThink(ent) && ent.inUse) {
          ent.angles = { x: ent.angles.x + ent.avelocity.x * frametime, y: ent.angles.y + ent.avelocity.y * frametime, z: ent.angles.z + ent.avelocity.z * frametime };
          ent.origin = { x: ent.origin.x + ent.velocity.x * frametime, y: ent.origin.y + ent.velocity.y * frametime, z: ent.origin.z + ent.velocity.z * frametime };
          this.linkentity(ent);
        }
        break;
      case MoveType.Step:
      case MoveType.Walk:
        // SV_Physics_Step: moves, then thinks.
        // before the move, so a ledge caught on the way up does not end a smart monster's leap
        if (this.smartMonsters && !ent.groundentity) carryLeap(ent, this.timeSeconds);
        physicsStep(ent, this, -this.gravity.z);
        break;
      case MoveType.Toss:
      case MoveType.Bounce:
      case MoveType.Fly:
      case MoveType.FlyMissile:
      case MoveType.WallBounce:
        // SV_Physics_Toss: think, then move.
        this.runThink(ent);
        if (!ent.inUse || ent.freePending) break;
        SV_Physics_Toss(ent, this, -this.gravity.z);
        break;
      default:
        this.runThink(ent);
        break;
    }

    // PGM: if we moved, check and fix origin if needed
    if (previousOrigin && ent.movetype === MoveType.Step) {
      const o = ent.origin;
      if (o.x !== previousOrigin.x || o.y !== previousOrigin.y || o.z !== previousOrigin.z) {
        const trace = this.trace(o, ent.mins, ent.maxs, previousOrigin, ent, getClipMask(ent));
        if (trace.allsolid || trace.startsolid) ent.origin = previousOrigin;
      }
    }

    ent.postthink?.(ent, this);
  }

  /** Paths of behaviours the last snapshot could not name (empty when a load will have them all). */
  readonly unsaveable = new Set<string>();

  createSnapshot(): EntitySystemSnapshot {
    this.unsaveable.clear();
    const entities: SerializedEntityState[] = [];
    for (const entity of this.pool) {
      const fields: Partial<Record<SerializableFieldName, SerializableEntityFieldValue>> = {};
      for (const descriptor of SERIALIZABLE_FIELDS) {
        const value = entity[descriptor.name];
        switch (descriptor.type) {
          case 'vec3':
            fields[descriptor.name] = serializeVec3(value as Vec3);
            break;
          case 'entity':
            fields[descriptor.name] = (value as Entity | null)?.index ?? null;
            break;
          case 'inventory':
            fields[descriptor.name] = serializeInventory(value as Record<string, number>);
            break;
          case 'callback':
            fields[descriptor.name] = value ? this.callbackToName.get(value as AnyCallback) ?? null : null;
            break;
          default:
            // a field never set is left out, so it loads as unset and not as null
            if (value !== undefined) fields[descriptor.name] = value as SerializableEntityFieldValue;
            break;
        }
      }
      // Everything the field table does not list, so nothing added to Entity is silently dropped.
      const extra: Record<string, SaveValue> = {};
      // keys, not entries: an entity has too many fields for V8's fast mode, where entries costs 5x
      for (const name of Object.keys(entity)) {
        if (UNSAVED_KEYS.has(name)) continue;
        const encoded = encodeValue((entity as unknown as Record<string, unknown>)[name], this.unsaveable, name);
        if (encoded !== undefined) extra[name] = encoded;
      }
      entities.push({
        index: entity.index,
        fields,
        extra,
      });
    }

    return {
      timeSeconds: this.currentTimeSeconds,
      pool: this.pool.createSnapshot(),
      entities,
      thinks: [],
      awareness: {
        frameNumber: this.targetAwareness.frameNumber,
        sightEntityIndex: this.targetAwareness.sightEntity?.index ?? null,
        sightEntityFrame: this.targetAwareness.sightEntityFrame,
        soundEntityIndex: this.targetAwareness.soundEntity?.index ?? null,
        soundEntityFrame: this.targetAwareness.soundEntityFrame,
        sound2EntityIndex: this.targetAwareness.sound2Entity?.index ?? null,
        sound2EntityFrame: this.targetAwareness.sound2EntityFrame,
        sightClientIndex: this.targetAwareness.sightClient?.index ?? null,
      },
      crossLevelFlags: this.crossLevelFlags,
      crossUnitFlags: this.crossUnitFlags,
      modules: Object.fromEntries(saveableStates.flatMap((state) => {
        const encoded = encodeValue(state.get(this), this.unsaveable, state.name);
        return encoded === undefined ? [] : [[state.name, encoded]];
      })),
      levelGravity: this.levelGravity,
      level: {
        next_auto_save: this.level.next_auto_save,
        health_bar_entities: [null, null, null, null], // Transient
        intermission_angle: { ...this.level.intermission_angle },
        intermission_origin: { ...this.level.intermission_origin },
        helpmessage1: this.level.helpmessage1,
        helpmessage2: this.level.helpmessage2,
        help1changed: this.level.help1changed,
        help2changed: this.level.help2changed,
        total_secrets: this.level.total_secrets ?? 0,
        found_secrets: this.level.found_secrets ?? 0,
        total_goals: this.level.total_goals ?? 0,
        found_goals: this.level.found_goals ?? 0,
        intermissiontime: this.level.intermissiontime ?? 0,
        exitintermission: this.level.exitintermission ?? false,
        changemap: this.level.changemap ?? null,
        intermission_eou: this.level.intermission_eou ?? false,
        level_intermission_set: this.level.level_intermission_set ?? false,
      },
    };
  }

  /** Throws unless restore() can take the snapshot's entity slots; changes nothing. */
  validateSnapshot(snapshot: EntitySystemSnapshot): void {
    this.pool.validate(snapshot.pool);
  }

  restore(snapshot: EntitySystemSnapshot, callbackRegistry?: CallbackRegistry, hostTimeSeconds = snapshot.timeSeconds): void {
    this.validateSnapshot(snapshot);
    this.spatialGrid.clear(); // Clear grid before restoring
    this.linkedEntities.clear();
    this.targetNameIndex.clear();
    this.currentTimeSeconds = snapshot.timeSeconds;
    this.hostTimeSeconds = hostTimeSeconds;
    this.targetAwareness.timeSeconds = snapshot.timeSeconds;
    this.crossLevelFlags = snapshot.crossLevelFlags ?? 0;
    this.crossUnitFlags = snapshot.crossUnitFlags ?? 0;
    if (snapshot.levelGravity !== undefined && Number.isFinite(snapshot.levelGravity)) {
      this.setGravity(snapshot.levelGravity);
    }
    if (snapshot.level) {
        this.level = { ...snapshot.level };
        this.level.health_bar_entities = [null, null, null, null];
        if (!this.level.intermission_angle) this.level.intermission_angle = { x: 0, y: 0, z: 0 };
        if (!this.level.intermission_origin) this.level.intermission_origin = { x: 0, y: 0, z: 0 };
        if (this.level.helpmessage1 === undefined) this.level.helpmessage1 = "";
        if (this.level.helpmessage2 === undefined) this.level.helpmessage2 = "";
        if (this.level.help1changed === undefined) this.level.help1changed = 0;
        if (this.level.help2changed === undefined) this.level.help2changed = 0;
    }
    // out of the host's collision world before the slots are cleared
    for (const entity of this.pool) if (entity !== this.pool.world) this.imports.unlinkentity?.(entity);
    this.pool.restore(snapshot.pool);
    this.pool.now = snapshot.timeSeconds;

    const indexToEntity = new Map<number, Entity>();
    for (const entity of this.pool) {
      indexToEntity.set(entity.index, entity);
    }

    // Restore awareness
    if (snapshot.awareness) {
      this.frameNumber = snapshot.awareness.frameNumber;
      this.targetAwareness.frameNumber = snapshot.awareness.frameNumber;
      this.targetAwareness.sightEntity = snapshot.awareness.sightEntityIndex !== null ? indexToEntity.get(snapshot.awareness.sightEntityIndex) || null : null;
      this.targetAwareness.sightEntityFrame = snapshot.awareness.sightEntityFrame;
      this.targetAwareness.soundEntity = snapshot.awareness.soundEntityIndex !== null ? indexToEntity.get(snapshot.awareness.soundEntityIndex) || null : null;
      this.targetAwareness.soundEntityFrame = snapshot.awareness.soundEntityFrame;
      this.targetAwareness.sound2Entity = snapshot.awareness.sound2EntityIndex !== null ? indexToEntity.get(snapshot.awareness.sound2EntityIndex) || null : null;
      this.targetAwareness.sound2EntityFrame = snapshot.awareness.sound2EntityFrame;
      this.targetAwareness.sightClient = snapshot.awareness.sightClientIndex !== null ? indexToEntity.get(snapshot.awareness.sightClientIndex) || null : null;
    }

    const pendingEntityRefs: Array<{ entity: Entity; name: SerializableFieldName; targetIndex: number | null }>
      = [];

    for (const serialized of snapshot.entities) {
      const entity = indexToEntity.get(serialized.index);
      if (!entity) {
        continue;
      }

      for (const name of Object.keys(serialized.fields) as SerializableFieldName[]) {
        const value = serialized.fields[name];
        const descriptor = DESCRIPTORS.get(name);
        if (!descriptor || value === undefined) {
          continue;
        }

        switch (descriptor.type) {
          case 'vec3':
            assignField(entity, name, deserializeVec3(value) as Entity[typeof name]);
            break;
          case 'entity':
            pendingEntityRefs.push({
              entity,
              name: descriptor.name,
              targetIndex: value as number | null,
            });
            break;
          case 'inventory':
            assignField(entity, name, deserializeInventory(value) as Entity[typeof name]);
            break;
          case 'boolean':
            assignField(entity, name, Boolean(value) as Entity[typeof name]);
            break;
          case 'callback':
            if (value) {
              const callback = callbackRegistry?.get(value as string);
              if (callback) {
                assignField(entity, name, callback as Entity[typeof name]);
              }
            }
            break;
          default:
            assignField(entity, name, value as Entity[typeof name]);
            break;
        }
      }

      // Re-add to spatial grid AFTER fields are restored
      this.spatialGrid.insert(entity);
      this.linkedEntities.add(entity);
    }

    const lookup = (index: number) => indexToEntity.get(index) ?? this.pool.getByIndex(index) ?? null;
    for (const serialized of snapshot.entities) {
      const entity = indexToEntity.get(serialized.index);
      if (!entity) continue;
      // what the save does not mention was not set
      if (serialized.extra) {
        const own = entity as unknown as Record<string, unknown>;
        for (const name of Object.keys(own)) {
          const named = serialized.fields[name as SerializableFieldName]; // by a caller's CallbackRegistry
          if (!UNSAVED_KEYS.has(name) && name !== 'client' && !(name in serialized.extra) && !named && own[name] !== undefined) own[name] = undefined;
        }
      }
      for (const name of Object.keys(serialized.extra ?? {})) {
        const decoded = decodeValue(serialized.extra![name]!, this, lookup);
        const target = entity as unknown as Record<string, unknown>;
        // the client object is the host's too: fill it rather than replace it
        if (name === 'client' && target.client && decoded) {
          const client = target.client as Record<string, unknown>;
          for (const key of Object.keys(client)) if (!(key in (decoded as object))) client[key] = undefined;
          Object.assign(client, decoded);
        }
        else target[name] = decoded;
      }
      this.registerTarget(entity);
    }

    for (const state of saveableStates) {
      const value = snapshot.modules?.[state.name];
      state.set(this, value === undefined ? undefined : decodeValue(value, this, lookup));
    }

    for (const ref of pendingEntityRefs) {
      const target = ref.targetIndex === null ? null : indexToEntity.get(ref.targetIndex) ?? null;
      assignField(ref.entity, ref.name, target as Entity[SerializableFieldName]);
    }

    // and back in where the save has them, without the link itself changing anything it saved
    for (const entity of this.pool) {
      if (entity === this.pool.world || !entity.linkcount) continue;
      const { linkcount, size, absmin, absmax } = entity;
      this.imports.linkentity(entity);
      Object.assign(entity, { linkcount, size, absmin, absmax });
    }
  }


  /**
   * What a save does not keep: orders a load rebuilds by entity index (linked entities, each
   * targetname's firing order, the fallback grid's cells), the names behind sound indices,
   * level.current_entity and free slots' leftovers. For an in-memory snapshot that has to play on
   * exactly; taken after createSnapshot() (it adds to `unsaveable`), put back after restore().
   */
  snapshotOrder(): EntityOrderSnapshot {
    return {
      linked: Array.from(this.linkedEntities, (e) => e.index),
      targets: Array.from(this.targetNameIndex, ([name, set]) => [name, Array.from(set, (e) => e.index)] as const),
      sounds: [...this.soundNames],
      current: this.currentEntity?.index ?? null,
      grid: this.spatialGridInUse ? this.spatialGrid.snapshot() : null,
      freed: this.pool.snapshotFreed(this.unsaveable),
    };
  }

  restoreOrder(order: EntityOrderSnapshot): void {
    const entity = (index: number) => this.pool.getByIndex(index)!;
    this.pool.restoreFreed(order.freed, this, (index) => this.pool.getByIndex(index) ?? null);
    this.currentEntity = order.current === null ? null : entity(order.current);
    this.linkedEntities.clear();
    for (const index of order.linked) this.linkedEntities.add(entity(index));
    this.spatialGridInUse = order.grid !== null;
    this.spatialGrid.restore(order.grid ?? [], entity);
    this.targetNameIndex.clear();
    for (const [name, indices] of order.targets) this.targetNameIndex.set(name, new Set(indices.map(entity)));
    this.soundNames.clear();
    for (const [index, name] of order.sounds) this.soundNames.set(index, name);
  }

  private registerTarget(entity: Entity): void {
    if (!entity.targetname) {
      return;
    }
    let bucket = this.targetNameIndex.get(entity.targetname);
    if (!bucket) {
      bucket = new Set<Entity>();
      this.targetNameIndex.set(entity.targetname, bucket);
    }
    bucket.add(entity);
  }

  unregisterTarget(entity: Entity): void {
    if (!entity.targetname) {
      return;
    }
    const bucket = this.targetNameIndex.get(entity.targetname);
    if (!bucket) {
      return;
    }
    bucket.delete(entity);
    if (bucket.size === 0) {
      this.targetNameIndex.delete(entity.targetname);
    }
  }

  /** G_UseTargets' killtargets and targets. */
  private useTargetsImmediate(entity: Entity, activator: Entity | null): void {
    if (entity.killtarget) {
      for (const t of this.findByTargetName(entity.killtarget)) {
        if (t.teammaster) {
          if (t.flags & EntityFlags.TeamSlave) {
            // if this entity is part of a chain, cleanly remove it
            for (let master: Entity | null = t.teammaster; master; master = master.teamchain) {
              if (master.teamchain === t) {
                master.teamchain = t.teamchain;
                break;
              }
            }
          } else if (t.flags & EntityFlags.TeamMaster) {
            // [Paril-KEX] remove teammaster too
            t.teammaster.flags &= ~EntityFlags.TeamMaster;
            const newMaster = t.teammaster.teamchain;
            if (newMaster) {
              newMaster.flags |= EntityFlags.TeamMaster;
              newMaster.flags &= ~EntityFlags.TeamSlave;
              for (let m: Entity | null = newMaster; m; m = m.teamchain) m.teammaster = newMaster;
            }
          }
        }
        // [Paril-KEX] if we killtarget a monster, clean up properly
        if (t.svflags & ServerFlags.Monster) {
          if (!t.deadflag && !(t.monsterinfo.aiflags & AIFlags.DoNotCount) && !(t.spawnflags & SPAWNFLAG_MONSTER_DEAD)) G_MonsterKilled(t, this);
        }
        this.free(t);
        if (!entity.inUse) return; // entity was removed while using killtargets
      }
    }

    if (entity.target) {
      for (const t of this.findByTargetName(entity.target)) {
        // doors fire area portals in a specific way
        const cls = entity.classname?.toLowerCase();
        if (t.classname?.toLowerCase() === 'func_areaportal' &&
          (cls === 'func_door' || cls === 'func_door_rotating' || cls === 'func_door_secret' || cls === 'func_water')) continue;
        if (t !== entity) t.use?.(t, entity, activator);
        if (!entity.inUse) return; // entity was removed while using targets
      }
    }
  }

}

/** Think_Delay, on the edict G_UseTargets makes for a delayed firing. */
const delayedUseThink = bound('entities/system:delayedUse', (sys) => (self: Entity) => {
  sys.useTargets(self, self.activator);
  sys.free(self);
});

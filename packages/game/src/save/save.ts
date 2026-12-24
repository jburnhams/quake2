import type { CvarRegistry } from '@quake2ts/engine';
import { CvarFlags, RandomGenerator, type RandomGeneratorState } from '@quake2ts/shared';
import type { RandomGenerator as RandomGeneratorType } from '@quake2ts/shared';
import type {
  CallbackRegistry,
  EntitySystem,
  EntitySystemSnapshot,
  SerializedEntityState,
  SerializedTargetAwareness,
} from '../entities/index.js';
import {
  type PlayerInventory,
  type SerializedPlayerInventory,
  deserializePlayerInventory,
  serializePlayerInventory,
} from '../inventory/index.js';
import type { LevelClock, LevelFrameState } from '../level.js';
import { FNV_OFFSET_BASIS, hashNumber, hashString } from '../checksum.js';

export const SAVE_FORMAT_VERSION = 2;

export interface CvarSaveEntry {
  readonly name: string;
  readonly value: string;
  readonly flags: CvarFlags;
}

export interface GameSaveFile {
  readonly version: number;
  readonly timestamp: number;
  readonly map: string;
  readonly difficulty: number;
  readonly playtimeSeconds: number;
  readonly gameState: Record<string, unknown>;
  readonly level: LevelFrameState;
  readonly rng: RandomGeneratorState;
  readonly entities: EntitySystemSnapshot;
  readonly cvars: readonly CvarSaveEntry[];
  readonly configstrings: readonly string[];
  readonly player?: SerializedPlayerInventory;
  readonly checksum?: number;
}

export interface SaveCreationOptions {
  readonly map: string;
  readonly difficulty: number;
  readonly playtimeSeconds: number;
  readonly levelState: LevelFrameState;
  readonly entitySystem: EntitySystem;
  readonly rngState: RandomGeneratorState;
  readonly configstrings?: readonly string[];
  readonly cvars?: CvarRegistry;
  readonly gameState?: Record<string, unknown>;
  readonly timestamp?: number;
  readonly player?: PlayerInventory;
  /** False leaves the checksum out: it costs several times the rest, and a save kept in memory needs none. */
  readonly checksum?: boolean;
}

export interface SaveApplyTargets {
  readonly levelClock: LevelClock;
  readonly entitySystem: EntitySystem;
  readonly rng: RandomGeneratorType;
  readonly cvars?: CvarRegistry;
  readonly player?: PlayerInventory;
  readonly callbackRegistry?: CallbackRegistry;
}

export interface ParseSaveOptions {
  readonly allowNewerVersion?: boolean;
}

const MIN_SUPPORTED_VERSION = 1;

function ensureObject(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be an object`);
  }
  return value as Record<string, unknown>;
}

function ensureNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${label} must be a finite number`);
  }
  return value;
}

function ensureNumberOrDefault(value: unknown, label: string, defaultValue: number): number {
  if (value === undefined) {
    return defaultValue;
  }
  return ensureNumber(value, label);
}

function ensureString(value: unknown, label: string): string {
  if (typeof value !== 'string') {
    throw new Error(`${label} must be a string`);
  }
  return value;
}

function ensureNumberArray(value: unknown, label: string): readonly number[] {
  if (!Array.isArray(value)) {
    throw new Error(`${label} must be an array`);
  }
  for (const element of value) {
    ensureNumber(element, `${label} element`);
  }
  return value;
}

function parseLevelState(raw: unknown): LevelFrameState {
  if (raw === undefined) {
    return { frameNumber: 0, timeSeconds: 0, previousTimeSeconds: 0, deltaSeconds: 0 };
  }

  const level = ensureObject(raw, 'level');
  return {
    frameNumber: ensureNumberOrDefault(level.frameNumber, 'level.frameNumber', 0),
    timeSeconds: ensureNumberOrDefault(level.timeSeconds, 'level.timeSeconds', 0),
    previousTimeSeconds: ensureNumberOrDefault(level.previousTimeSeconds, 'level.previousTimeSeconds', 0),
    deltaSeconds: ensureNumberOrDefault(level.deltaSeconds, 'level.deltaSeconds', 0),
  };
}

function parseGlibcState(raw: unknown): { head: number; ring: readonly number[] } {
  const glibc = ensureObject(raw, 'rng.glibc');
  const head = ensureNumber(glibc.head, 'rng.glibc.head');
  const ring = ensureNumberArray(glibc.ring, 'rng.glibc.ring');
  if (!Number.isInteger(head) || head < 0 || head >= ring.length || ring.length !== 34) throw new Error('rng.glibc is not a rand() state');
  return { head, ring };
}

function parseRngState(raw: unknown): RandomGeneratorState {
  if (raw === undefined) {
    return new RandomGenerator().getState();
  }

  const rng = ensureObject(raw, 'rng');
  const mt = ensureObject(rng.mt, 'rng.mt');
  const state = ensureNumberArray(mt.state, 'rng.mt.state');
  return {
    mt: {
      index: ensureNumber(mt.index, 'rng.mt.index'),
      state,
    },
    // 3.21's rand() (Glibc321Random)
    ...(rng.glibc !== undefined ? { glibc: parseGlibcState(rng.glibc) } : {}),
  };
}

function parseThinkEntries(raw: unknown): EntitySystemSnapshot['thinks'] {
  if (raw === undefined) {
    return [];
  }

  if (!Array.isArray(raw)) {
    throw new Error('thinks must be an array');
  }

  return raw.map((entry, idx) => {
    const think = ensureObject(entry, `thinks[${idx}]`);
    return {
      time: ensureNumber(think.time, `thinks[${idx}].time`),
      entityIndex: ensureNumber(think.entityIndex, `thinks[${idx}].entityIndex`),
    };
  });
}

function parseAwareness(raw: unknown): SerializedTargetAwareness {
  if (raw === undefined) {
    // Return default empty awareness for older saves or missing data
    return {
      frameNumber: 0,
      sightEntityIndex: null,
      sightEntityFrame: 0,
      soundEntityIndex: null,
      soundEntityFrame: 0,
      sound2EntityIndex: null,
      sound2EntityFrame: 0,
      sightClientIndex: null,
    };
  }
  const awareness = ensureObject(raw, 'awareness');

  // Helper to allow null or number
  const ensureIndex = (val: unknown, lbl: string): number | null => {
      if (val === null) return null;
      return ensureNumber(val, lbl);
  };

  return {
    frameNumber: ensureNumber(awareness.frameNumber, 'awareness.frameNumber'),
    sightEntityIndex: ensureIndex(awareness.sightEntityIndex, 'awareness.sightEntityIndex'),
    sightEntityFrame: ensureNumber(awareness.sightEntityFrame, 'awareness.sightEntityFrame'),
    soundEntityIndex: ensureIndex(awareness.soundEntityIndex, 'awareness.soundEntityIndex'),
    soundEntityFrame: ensureNumber(awareness.soundEntityFrame, 'awareness.soundEntityFrame'),
    sound2EntityIndex: ensureIndex(awareness.sound2EntityIndex, 'awareness.sound2EntityIndex'),
    sound2EntityFrame: ensureNumber(awareness.sound2EntityFrame, 'awareness.sound2EntityFrame'),
    sightClientIndex: ensureIndex(awareness.sightClientIndex, 'awareness.sightClientIndex'),
  };
}

function parseEntityFields(raw: unknown): SerializedEntityState['fields'] {
  if (raw === undefined) {
    return {};
  }

  const fields = ensureObject(raw, 'entity.fields');
  const parsed: SerializedEntityState['fields'] = {};
  for (const [name, value] of Object.entries(fields)) {
    if (value === null) {
      parsed[name as keyof SerializedEntityState['fields']] = null;
      continue;
    }

    switch (typeof value) {
      case 'number':
      case 'string':
      case 'boolean':
        parsed[name as keyof SerializedEntityState['fields']] = value;
        break;
      default: {
        if (!Array.isArray(value)) {
          const object = ensureObject(value, name);
          const inventory: Record<string, number> = {};
          for (const [entryName, entryValue] of Object.entries(object)) {
            inventory[entryName] = ensureNumber(entryValue, `${name}.${entryName}`);
          }
          parsed[name as keyof SerializedEntityState['fields']] = inventory;
          break;
        }
        if (Array.isArray(value) && value.length === 3) {
          const [x, y, z] = value;
          parsed[name as keyof SerializedEntityState['fields']] = [
            ensureNumber(x, `${name}[0]`),
            ensureNumber(y, `${name}[1]`),
            ensureNumber(z, `${name}[2]`),
          ];
          break;
        }
        throw new Error(`Unsupported entity field value for ${name}`);
      }
    }
  }
  return parsed;
}

function parseEntities(raw: unknown): SerializedEntityState[] {
  if (!Array.isArray(raw)) {
    throw new Error('entities must be an array');
  }

  return raw.map((entry, idx) => {
    const entity = ensureObject(entry, `entities[${idx}]`);
    return {
      index: ensureNumber(entity.index, `entities[${idx}].index`),
      fields: parseEntityFields(entity.fields),
      ...(entity.extra !== undefined
        ? { extra: ensureObject(entity.extra, `entities[${idx}].extra`) as SerializedEntityState['extra'] }
        : {}),
    };
  });
}

function parsePool(raw: unknown): EntitySystemSnapshot['pool'] {
  const pool = ensureObject(raw, 'pool');
  return {
    capacity: ensureNumber(pool.capacity, 'pool.capacity'),
    activeOrder: ensureNumberArray(pool.activeOrder, 'pool.activeOrder'),
    ...(pool.numEdicts !== undefined ? { numEdicts: ensureNumber(pool.numEdicts, 'pool.numEdicts') } : {}),
    ...(pool.freeTimes !== undefined
      ? {
          freeTimes: (Array.isArray(pool.freeTimes) ? pool.freeTimes : ensureNumberArray(pool.freeTimes, 'pool.freeTimes')).map((pair, i) => {
            const [index, time, spawnCount] = ensureNumberArray(pair, `pool.freeTimes[${i}]`);
            return [index, time, spawnCount] as const;
          }),
        }
      : {}),
    // older saves kept these; they are read and ignored
    ...(pool.freeList !== undefined ? { freeList: ensureNumberArray(pool.freeList, 'pool.freeList') } : {}),
    ...(pool.pendingFree !== undefined ? { pendingFree: ensureNumberArray(pool.pendingFree, 'pool.pendingFree') } : {}),
  };
}

/** A level vector ({x, y, z}), or the origin for one that is missing or malformed. */
function parseLevelVec(raw: unknown): { x: number; y: number; z: number } {
  const v = raw as { x?: unknown; y?: unknown; z?: unknown } | undefined;
  const n = (c: unknown) => (typeof c === 'number' && Number.isFinite(c) ? c : 0);
  return { x: n(v?.x), y: n(v?.y), z: n(v?.z) };
}

function parseEntitySnapshot(raw: unknown): EntitySystemSnapshot {
  const snapshot = ensureObject(raw, 'entities');

  // Extract level state
  const levelState = ensureObject(snapshot.level || {}, 'entities.level');

  return {
    timeSeconds: ensureNumber(snapshot.timeSeconds, 'entities.timeSeconds'),
    pool: parsePool(snapshot.pool),
    entities: parseEntities(snapshot.entities),
    thinks: parseThinkEntries(snapshot.thinks),
    awareness: parseAwareness(snapshot.awareness),
    crossLevelFlags: ensureNumberOrDefault(snapshot.crossLevelFlags, 'entities.crossLevelFlags', 0),
    crossUnitFlags: ensureNumberOrDefault(snapshot.crossUnitFlags, 'entities.crossUnitFlags', 0),
    ...(snapshot.modules !== undefined ? { modules: ensureObject(snapshot.modules, 'entities.modules') as EntitySystemSnapshot['modules'] } : {}),
    ...(snapshot.levelGravity !== undefined
      ? { levelGravity: ensureNumber(snapshot.levelGravity, 'entities.levelGravity') }
      : {}),
    level: {
        next_auto_save: ensureNumberOrDefault(levelState.next_auto_save, 'level.next_auto_save', 0),
        health_bar_entities: [null, null, null, null],
        intermission_angle: parseLevelVec(levelState.intermission_angle),
        intermission_origin: parseLevelVec(levelState.intermission_origin),
        helpmessage1: ensureString(levelState.helpmessage1 || "", 'level.helpmessage1'),
        helpmessage2: ensureString(levelState.helpmessage2 || "", 'level.helpmessage2'),
        help1changed: ensureNumberOrDefault(levelState.help1changed, 'level.help1changed', 0),
        help2changed: ensureNumberOrDefault(levelState.help2changed, 'level.help2changed', 0),
        total_secrets: ensureNumberOrDefault(levelState.total_secrets, 'level.total_secrets', 0),
        found_secrets: ensureNumberOrDefault(levelState.found_secrets, 'level.found_secrets', 0),
        total_goals: ensureNumberOrDefault(levelState.total_goals, 'level.total_goals', 0),
        found_goals: ensureNumberOrDefault(levelState.found_goals, 'level.found_goals', 0),
        intermissiontime: ensureNumberOrDefault(levelState.intermissiontime, 'level.intermissiontime', 0),
        exitintermission: levelState.exitintermission === true,
        changemap: typeof levelState.changemap === 'string' ? levelState.changemap : null,
        intermission_eou: levelState.intermission_eou === true,
        level_intermission_set: levelState.level_intermission_set === true,
        // only those the save has, so an older save still matches its checksum
        ...Object.fromEntries(
          ['mapname', 'total_monsters', 'killed_monsters', 'disguise_violation_time', 'disguise_violator_index', 'health_bar_indices']
            .filter((name) => (levelState as Record<string, unknown>)[name] !== undefined)
            .map((name) => [name, (levelState as Record<string, unknown>)[name]]),
        ),
    },
  };
}

function parseCvars(raw: unknown): CvarSaveEntry[] {
  if (raw === undefined) {
    return [];
  }

  if (!Array.isArray(raw)) {
    throw new Error('cvars must be an array');
  }

  return raw.map((entry, idx) => {
    const cvar = ensureObject(entry, `cvars[${idx}]`);
    return {
      name: ensureString(cvar.name, `cvars[${idx}].name`),
      value: ensureString(cvar.value, `cvars[${idx}].value`),
      flags: ensureNumber(cvar.flags, `cvars[${idx}].flags`) as CvarFlags,
    };
  });
}

function parseConfigstrings(raw: unknown): string[] {
  if (raw === undefined) {
    return [];
  }

  if (!Array.isArray(raw)) {
    throw new Error('configstrings must be an array');
  }

  return raw.map((value, idx) => ensureString(value, `configstrings[${idx}]`));
}

function parseGameState(raw: unknown): Record<string, unknown> {
  if (raw === undefined) {
    return {};
  }

  return ensureObject(raw, 'gameState');
}

function serializeCvars(registry: CvarRegistry | undefined): CvarSaveEntry[] {
  if (!registry) {
    return [];
  }

  return registry
    .list()
    .filter((cvar) => (cvar.flags & CvarFlags.Archive) !== 0)
    .map((cvar) => ({ name: cvar.name, value: cvar.string, flags: cvar.flags }));
}

function applyCvars(entries: readonly CvarSaveEntry[], registry: CvarRegistry | undefined): void {
  if (!registry) {
    return;
  }

  for (const entry of entries) {
    const existing = registry.get(entry.name);
    if (existing) {
      existing.set(entry.value);
    } else {
      registry.register({ name: entry.name, defaultValue: entry.value, flags: entry.flags });
    }
  }
}

function cloneRngState(state: RandomGeneratorState): RandomGeneratorState {
  return structuredClone(state);
}

function hashValue(hash: number, value: unknown): number {
  if (value === null || value === undefined) {
    return hash;
  }
  if (typeof value === 'number') {
    return hashNumber(hash, value);
  }
  if (typeof value === 'string') {
    return hashString(hash, value);
  }
  if (typeof value === 'boolean') {
    return hashNumber(hash, value ? 1 : 0);
  }
  if (Array.isArray(value)) {
    let h = hash;
    for (const item of value) {
      h = hashValue(h, item);
    }
    return h;
  }
  if (typeof value === 'object') {
    let h = hash;
    const keys = Object.keys(value).sort();
    for (const key of keys) {
      h = hashString(h, key);
      h = hashValue(h, (value as Record<string, unknown>)[key]);
    }
    return h;
  }
  return hash;
}

export function calculateSaveChecksum(save: Omit<GameSaveFile, 'checksum'>): number {
  let hash = FNV_OFFSET_BASIS;

  hash = hashNumber(hash, save.version);
  hash = hashNumber(hash, save.timestamp);
  hash = hashString(hash, save.map);
  hash = hashNumber(hash, save.difficulty);
  hash = hashNumber(hash, save.playtimeSeconds);

  hash = hashValue(hash, save.gameState);
  hash = hashValue(hash, save.level);
  hash = hashValue(hash, save.rng);
  hash = hashValue(hash, save.entities);
  hash = hashValue(hash, save.cvars);
  hash = hashValue(hash, save.configstrings);

  if (save.player) {
    hash = hashValue(hash, save.player);
  }

  return hash >>> 0;
}

export function createSaveFile(options: SaveCreationOptions): GameSaveFile {
  const {
    map,
    difficulty,
    playtimeSeconds,
    levelState,
    entitySystem,
    rngState,
    configstrings = [],
    cvars,
    gameState = {},
    timestamp = Date.now(),
    player,
    checksum = true,
  } = options;

  const saveWithoutChecksum: Omit<GameSaveFile, 'checksum'> = {
    version: SAVE_FORMAT_VERSION,
    timestamp,
    map,
    difficulty,
    playtimeSeconds,
    gameState: { ...gameState },
    level: { ...levelState },
    rng: cloneRngState(rngState),
    entities: entitySystem.createSnapshot(),
    cvars: serializeCvars(cvars),
    configstrings: [...configstrings],
    player: player ? serializePlayerInventory(player) : undefined,
  };

  if (!checksum) return saveWithoutChecksum;
  return {
    ...saveWithoutChecksum,
    checksum: calculateSaveChecksum(saveWithoutChecksum),
  };
}

export function parseSaveFile(serialized: unknown, options: ParseSaveOptions = {}): GameSaveFile {
  const { allowNewerVersion = true } = options;
  const raw = typeof serialized === 'string' ? JSON.parse(serialized) : serialized;
  const save = ensureObject(raw, 'save');

  const versionValue = save.version ?? SAVE_FORMAT_VERSION;
  const version = ensureNumber(versionValue, 'version');
  if (version < MIN_SUPPORTED_VERSION) {
    throw new Error(`Unsupported save version ${version}`);
  }
  if (version > SAVE_FORMAT_VERSION && !allowNewerVersion) {
    throw new Error(`Save version ${version} is newer than supported ${SAVE_FORMAT_VERSION}`);
  }

  const parsedSave: GameSaveFile = {
    version,
    timestamp: ensureNumber(save.timestamp, 'timestamp'),
    map: ensureString(save.map, 'map'),
    difficulty: ensureNumber(save.difficulty, 'difficulty'),
    playtimeSeconds: ensureNumber(save.playtimeSeconds, 'playtimeSeconds'),
    gameState: parseGameState(save.gameState),
    level: parseLevelState(save.level),
    rng: parseRngState(save.rng),
    entities: parseEntitySnapshot(save.entities),
    cvars: parseCvars(save.cvars),
    configstrings: parseConfigstrings(save.configstrings),
    player: save.player ? (save.player as SerializedPlayerInventory) : undefined,
    checksum: save.checksum !== undefined ? ensureNumber(save.checksum, 'checksum') : undefined,
  };

  if (parsedSave.checksum !== undefined) {
    const calculated = calculateSaveChecksum(parsedSave);
    if (calculated !== parsedSave.checksum) {
      throw new Error(`Save file checksum mismatch: expected ${parsedSave.checksum}, calculated ${calculated}`);
    }
  }

  return parsedSave;
}

export function applySaveFile(save: GameSaveFile, targets: SaveApplyTargets): void {
  targets.levelClock.restore(save.level);
  targets.entitySystem.restore(save.entities, targets.callbackRegistry, save.level.timeSeconds);
  targets.rng.setState(save.rng);
  applyCvars(save.cvars, targets.cvars);

  if (save.player && targets.player) {
    const deserialized = deserializePlayerInventory(save.player);
    Object.assign(targets.player, deserialized);
  }
}

/**
 * id's g_save.cpp writes every function and mmove_t pointer by name (SAVE_DATA_LIST) and looks it
 * up again on load. The same here: a module registers each behaviour it puts on an entity, and a
 * save holds the name.
 */
import type { MonsterMove } from '../entities/entity.js';
import type { EntitySystem } from '../entities/system.js';

type Fn = (...args: never[]) => unknown;

interface Saved {
  /** The function or move for the game being loaded. */
  readonly resolve: (sys: EntitySystem) => unknown;
}

const byName = new Map<string, Saved>();
const names = new WeakMap<object, string>();

function register(name: string, value: object, resolve: Saved['resolve']): void {
  if (byName.has(name)) throw new Error(`saveable name used twice: ${name}`);
  byName.set(name, { resolve });
  names.set(value, name);
}

/** A module-level function an entity may hold (think, stand, attack...). */
export function saveable<F extends Fn>(name: string, fn: F): F {
  register(name, fn, () => fn);
  return fn;
}

/** One module's behaviours and move tables (the C's mmove_t), each as `module:name`. */
export function saveables(module: string, all: Record<string, Fn | MonsterMove>): void {
  for (const [name, value] of Object.entries(all)) {
    // a table two names share keeps its first
    if (!names.has(value)) register(`${module}:${name}`, value, () => value);
  }
}

/**
 * For a callback that needs the game it runs in (pain, die, touch and use are not passed it):
 * `const die = bound('berserk_die', (sys) => (self, ...) => ...)`, then `self.die = die(sys)`.
 * One function per game, so identity tests hold.
 */
export function bound<F extends Fn>(name: string, make: (sys: EntitySystem) => F): (sys: EntitySystem) => F {
  const made = new WeakMap<EntitySystem, F>();
  const get = (sys: EntitySystem): F => {
    let fn = made.get(sys);
    if (!fn) {
      fn = make(sys);
      // a pickup this game never registered (a mod not loaded): the loader warns
      if (!fn) return fn;
      made.set(sys, fn);
      names.set(fn, name);
    }
    return fn;
  };
  if (byName.has(name)) throw new Error(`saveable name used twice: ${name}`);
  byName.set(name, { resolve: get });
  return get;
}

export function saveableName(value: object): string | undefined {
  return names.get(value);
}

export function resolveSaveable(name: string, sys: EntitySystem): unknown {
  return byName.get(name)?.resolve(sys);
}

/** A module's own state for one game (what the C keeps in a file-scope variable). */
export interface SaveableState {
  readonly name: string;
  get(sys: EntitySystem): unknown;
  set(sys: EntitySystem, value: unknown): void;
}

export const saveableStates: SaveableState[] = [];

export function saveableState(state: SaveableState): void {
  if (saveableStates.some((s) => s.name === state.name)) throw new Error(`saveable name used twice: ${state.name}`);
  saveableStates.push(state);
}

export function saveableMap<V>(name: string, map: WeakMap<EntitySystem, V>): WeakMap<EntitySystem, V> {
  saveableState({
    name,
    get: (sys) => map.get(sys),
    set: (sys, value) => {
      if (value === undefined) map.delete(sys);
      else map.set(sys, value as V);
    },
  });
  return map;
}

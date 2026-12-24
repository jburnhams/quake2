/** The level's ED_CallSpawn warning sink, for behaviours that warn after spawning. */
import type { EntitySystem } from './system.js';

const sinks = new WeakMap<EntitySystem, (message: string) => void>();

export function setWarnSink(sys: EntitySystem, warn: (message: string) => void): void {
  sinks.set(sys, warn);
}

export function warnFor(sys: EntitySystem): (message: string) => void {
  return sinks.get(sys) ?? ((message) => console.warn(message));
}

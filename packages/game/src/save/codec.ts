/** Entity state as JSON: entities by index, functions and moves by their saveable name. */
import { Entity } from '../entities/entity.js';
import type { EntitySystem } from '../entities/system.js';
import { resolveSaveable, saveableName } from './saveable.js';

export type SaveValue = null | boolean | number | string | SaveValue[] | { [key: string]: SaveValue };

/** `missing` collects what could not be named: each is a behaviour the load will not have. */
export function encodeValue(value: unknown, missing: Set<string>, path: string): SaveValue | undefined {
  switch (typeof value) {
    case 'boolean':
    case 'string':
      return value;
    case 'number':
      return Number.isFinite(value) && !Object.is(value, -0) ? value : { $n: String(Object.is(value, -0) ? '-0' : value) };
    case 'function': {
      const name = saveableName(value);
      if (name) return { $f: name };
      missing.add(path);
      return undefined;
    }
    case 'object': {
      if (value === null) return null;
      if (value instanceof Entity) return { $e: value.index };
      const name = saveableName(value);
      if (name) return { $f: name };
      if (Array.isArray(value)) return value.map((v, i) => encodeValue(v, missing, `${path}[]`) ?? null);
      if (value instanceof Set) return { $set: encodeValue([...value], missing, path)! };
      if (value instanceof Map) return { $map: encodeValue([...value], missing, path)! };
      const out: { [key: string]: SaveValue } = {};
      for (const [key, v] of Object.entries(value)) {
        const encoded = encodeValue(v, missing, `${path}.${key}`);
        if (encoded !== undefined) out[key] = encoded;
      }
      return out;
    }
    default:
      return undefined;
  }
}

export function decodeValue(value: SaveValue, sys: EntitySystem, entity: (index: number) => Entity | null): unknown {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map((v) => decodeValue(v, sys, entity));
  if ('$e' in value) return entity(value.$e as number);
  if ('$n' in value) return Number(value.$n);
  if ('$f' in value) {
    const found = resolveSaveable(value.$f as string, sys);
    if (found === undefined) console.warn(`save: unknown behaviour ${String(value.$f)}`);
    return found;
  }
  if ('$set' in value) return new Set(decodeValue(value.$set, sys, entity) as unknown[]);
  if ('$map' in value) return new Map(decodeValue(value.$map, sys, entity) as [unknown, unknown][]);
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) out[key] = decodeValue(v, sys, entity);
  return out;
}

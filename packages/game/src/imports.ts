import type { Vec3, CollisionPlane } from '@quake2ts/shared';
import type { Entity } from './entities/entity.js';
import type { ServerCommand } from '@quake2ts/shared';

export interface GameTraceResult {
  allsolid: boolean;
  startsolid: boolean;
  fraction: number;
  endpos: Vec3;
  plane: CollisionPlane | null;
  surfaceFlags: number;
  contents: number;
  ent: Entity | null;
}

export type TraceFunction = (
  start: Vec3,
  mins: Vec3 | null,
  maxs: Vec3 | null,
  end: Vec3,
  passent: Entity | null,
  contentmask: number
) => GameTraceResult;

export type PointContentsFunction = (point: Vec3) => number;

export type TraceModelFunction = (
  entity: Entity,
  start: Vec3,
  end: Vec3
) => GameTraceResult;

export enum MulticastType {
  All = 0,
  Pvs = 1,
  Phs = 2,
}

export interface GameImports {
  trace: TraceFunction;
  traceModel?: TraceModelFunction;

  pointcontents: PointContentsFunction;

  linkentity(ent: Entity): void;
  /** gi.unlinkentity: takes the entity out of the server's collision world. Called on free, as G_FreeEdict does. */
  unlinkentity?(ent: Entity): void;
  /** gi.setmodel: sets modelindex, and for a submodel ("*3") its mins and maxs. */
  setmodel?(ent: Entity, name: string): void;

  areaEdicts(mins: Vec3, maxs: Vec3): number[] | null;
  /** gi.inPHS: whether p2 is in the potentially hearable set of p1. Without it, everything is. */
  inPHS?(p1: Vec3, p2: Vec3): boolean;
  /** gi.inPVS: whether p2 is in the potentially visible set of p1. Without it, everything is. */
  inPVS?(p1: Vec3, p2: Vec3): boolean;
  /** gi.AreasConnected (by world points): whether two points lie in portal-connected BSP areas. */
  areasConnected?(p1: Vec3, p2: Vec3): boolean;

  multicast(origin: Vec3, type: MulticastType, event: ServerCommand, ...args: any[]): void;
  unicast(ent: Entity, reliable: boolean, event: ServerCommand, ...args: any[]): void;

  configstring(index: number, value: string): void;
  /** gi.positioned_sound: a sound (by its CS_SOUNDS index) at a fixed point, on `ent`'s channel. */
  positioned_sound?(origin: Vec3, ent: Entity, channel: number, soundindex: number, volume: number, attenuation: number, timeofs: number): void;
  serverCommand(cmd: string): void;
  setLagCompensation(active: boolean, client?: Entity, lagMs?: number): void;
}

export interface GameEngine {
    trace(start: Vec3, end: Vec3): unknown;
    traceModel?(entity: Entity, start: Vec3, end: Vec3): unknown;
    sound?(entity: Entity, channel: number, sound: string, volume: number, attenuation: number, timeofs: number): void;
    /** gi.local_sound: a sound only `target` hears. */
    localSound?(target: Entity, origin: Vec3 | null, entity: Entity, channel: number, sound: string, volume: number, attenuation: number, timeofs: number): void;
    soundIndex?(sound: string): number;
    centerprintf?(entity: Entity, message: string): void;
    modelIndex?(model: string): number;
    /** gi.imageindex: a pic's index in CS_IMAGES. */
    imageIndex?(image: string): number;
    multicast?(origin: Vec3, type: MulticastType, event: ServerCommand, ...args: any[]): void;
    unicast?(ent: Entity, reliable: boolean, event: ServerCommand, ...args: any[]): void;
    configstring?(index: number, value: string): void;
    serverCommand?(cmd: string): void;
    cvar?(name: string): { number: number; string: string; value: string } | undefined;
    setLagCompensation?(active: boolean, client?: Entity, lagMs?: number): void;
    setAreaPortalState?(portalNum: number, open: boolean): void;
}

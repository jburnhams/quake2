/** Player collision against the world plus whichever brush entities are solid, over the shared cmodel port. */
import type { BspMap } from '@quake2ts/formats/bsp';
import { collisionModelFromBsp, pointContents, traceBox, type CollisionModel, type CollisionTraceResult } from '@quake2ts/shared';
import type { MapEntity, Point } from './entities.js';

/** CONTENTS_SOLID | WINDOW | PLAYERCLIP | MONSTER */
export const MASK_PLAYERSOLID = 0x1 | 0x2 | 0x10000 | 0x2000000;

export interface Solid {
  readonly entity: number;
  readonly headnode: number;
  readonly offset: Point;
  /** world bounds */
  readonly mins: Point;
  readonly maxs: Point;
}

type V = { x: number; y: number; z: number };

export class MapCollision {
  readonly model: CollisionModel;

  constructor(bsp: BspMap) {
    this.model = collisionModelFromBsp(bsp);
  }

  /** A brush entity as an obstacle, displaced by `move` from where the map draws it. */
  solid(entity: MapEntity, move: Point = [0, 0, 0]): Solid {
    if (entity.model === undefined) throw new Error(`entity ${entity.id} has no brush model`);
    const add = (p: Point): Point => [p[0] + move[0], p[1] + move[1], p[2] + move[2]];
    return { entity: entity.id, headnode: this.model.bmodels[entity.model]!.headnode, offset: add(entity.offset), mins: add(entity.mins), maxs: add(entity.maxs) };
  }

  traceSolid(solid: Solid, start: V, mins: V, maxs: V, end: V, contentMask = MASK_PLAYERSOLID): CollisionTraceResult {
    const [ox, oy, oz] = solid.offset;
    const t = traceBox({ model: this.model, headnode: solid.headnode, mins, maxs, contentMask,
      start: { x: start.x - ox, y: start.y - oy, z: start.z - oz }, end: { x: end.x - ox, y: end.y - oy, z: end.z - oz } });
    return { ...t, endpos: { x: t.endpos.x + ox, y: t.endpos.y + oy, z: t.endpos.z + oz } };
  }

  trace(start: V, mins: V, maxs: V, end: V, solids: readonly Solid[] = []): CollisionTraceResult & { entity?: number } {
    let best: CollisionTraceResult & { entity?: number } = traceBox({ model: this.model, start, end, mins, maxs, contentMask: MASK_PLAYERSOLID });
    for (const s of solids) {
      if (!overlapsSweep(s, start, mins, maxs, end)) continue;
      const t = this.traceSolid(s, start, mins, maxs, end);
      if (t.allsolid || t.startsolid || t.fraction < best.fraction) {
        best = { ...t, entity: s.entity, startsolid: t.startsolid || best.startsolid, allsolid: t.allsolid || best.allsolid };
      }
    }
    return best;
  }

  contents(p: V): number {
    return pointContents(p, this.model);
  }
}

export function overlapsSweep(s: { mins: Point; maxs: Point }, start: V, mins: V, maxs: V, end: V): boolean {
  return (
    Math.min(start.x, end.x) + mins.x <= s.maxs[0] + 1 && Math.max(start.x, end.x) + maxs.x >= s.mins[0] - 1 &&
    Math.min(start.y, end.y) + mins.y <= s.maxs[1] + 1 && Math.max(start.y, end.y) + maxs.y >= s.mins[1] - 1 &&
    Math.min(start.z, end.z) + mins.z <= s.maxs[2] + 1 && Math.max(start.z, end.z) + maxs.z >= s.mins[2] - 1
  );
}

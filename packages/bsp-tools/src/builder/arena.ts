// A level made from numbers: a square room with a floor at z 0, walls, a ceiling, a ring of
// pillars to hide behind and a grid of lights, compiled with BspCompiler (direct lighting, so the
// room is lit, not fullbright). It needs no map file, so anything that runs the game (a lab, a
// test) can have an open space of any size. Textures are names from the Quake 2 demo's e1u1 set,
// which every copy of the game has; a game that lacks one draws the face without a texture.
import type { Vec3 } from '@quake2ts/shared';
import { BspCompiler, type CompileResult } from '../compiler/BspCompiler.js';
import { box } from './primitives.js';
import type { BrushDef, EntityDef } from './types.js';

export interface ArenaOptions {
  /** The floor's width and depth, inside the walls. Default 2048. */
  readonly size?: number;
  /** Floor to ceiling. Default 512. */
  readonly height?: number;
  /** Pillars in a ring halfway between the middle and the walls. Default 6. */
  readonly pillars?: number;
  /** A pillar's width. Default 96. */
  readonly pillarWidth?: number;
  /** The light value of each light in the grid (a light entity's "light"). Default 600. */
  readonly light?: number;
  /** Entities to add besides worldspawn and the lights (an info_player_start, monsters). */
  readonly entities?: readonly EntityDef[];
}

export const ARENA_TEXTURES = {
  floor: 'e1u1/floor3_1',
  wall: 'e1u1/metal2_1',
  ceiling: 'e1u1/ceil1_8',
  pillar: 'e1u1/box1_1',
} as const;

const WALL = 32;

/** The arena's resolved numbers, for placing things in it. */
export interface ArenaLayout {
  readonly size: number;
  readonly height: number;
  /** Each pillar's middle (at floor level) and half-width. */
  readonly pillars: readonly { readonly origin: Vec3; readonly half: number }[];
  readonly lights: readonly Vec3[];
}

/** Where everything goes, without compiling it. */
export function arenaLayout(options: ArenaOptions = {}): ArenaLayout {
  const size = options.size ?? 2048;
  const height = options.height ?? 512;
  const count = Math.max(0, Math.floor(options.pillars ?? 6));
  const half = (options.pillarWidth ?? 96) / 2;
  const ring = size / 4;
  const pillars = Array.from({ length: count }, (_, i) => {
    const a = (i / count) * Math.PI * 2 + Math.PI / count;
    return { origin: { x: Math.round(Math.cos(a) * ring), y: Math.round(Math.sin(a) * ring), z: 0 }, half };
  });
  // A light every 512 units or so, a little below the ceiling.
  const across = Math.max(1, Math.round(size / 512));
  const step = size / across;
  const lights: Vec3[] = [];
  for (let i = 0; i < across; i++) {
    for (let j = 0; j < across; j++) {
      lights.push({ x: -size / 2 + step * (i + 0.5), y: -size / 2 + step * (j + 0.5), z: height - 64 });
    }
  }
  return { size, height, pillars, lights };
}

/** The arena's brushes and entities, ready for a compiler. */
export function arenaSource(options: ArenaOptions = {}): { brushes: BrushDef[]; entities: EntityDef[]; layout: ArenaLayout } {
  const layout = arenaLayout(options);
  const { size, height } = layout;
  const outer = size + WALL * 2;
  const brushes: BrushDef[] = [
    box({ origin: { x: 0, y: 0, z: -WALL / 2 }, size: { x: outer, y: outer, z: WALL }, texture: ARENA_TEXTURES.floor }),
    box({ origin: { x: 0, y: 0, z: height + WALL / 2 }, size: { x: outer, y: outer, z: WALL }, texture: ARENA_TEXTURES.ceiling }),
    box({ origin: { x: 0, y: size / 2 + WALL / 2, z: height / 2 }, size: { x: outer, y: WALL, z: height }, texture: ARENA_TEXTURES.wall }),
    box({ origin: { x: 0, y: -size / 2 - WALL / 2, z: height / 2 }, size: { x: outer, y: WALL, z: height }, texture: ARENA_TEXTURES.wall }),
    box({ origin: { x: size / 2 + WALL / 2, y: 0, z: height / 2 }, size: { x: WALL, y: size, z: height }, texture: ARENA_TEXTURES.wall }),
    box({ origin: { x: -size / 2 - WALL / 2, y: 0, z: height / 2 }, size: { x: WALL, y: size, z: height }, texture: ARENA_TEXTURES.wall }),
    ...layout.pillars.map((p) =>
      box({ origin: { x: p.origin.x, y: p.origin.y, z: height / 2 }, size: { x: p.half * 2, y: p.half * 2, z: height }, texture: ARENA_TEXTURES.pillar }),
    ),
  ];
  const entities: EntityDef[] = [
    { classname: 'worldspawn', properties: { message: 'Arena' } },
    ...layout.lights.map((l) => ({ classname: 'light', properties: { origin: `${l.x} ${l.y} ${l.z}`, light: String(options.light ?? 600) } })),
    ...(options.entities ?? []),
  ];
  return { brushes, entities, layout };
}

/** The arena compiled to BSP data (BspWriter.write makes the file). */
export function buildArena(options: ArenaOptions = {}): CompileResult & { layout: ArenaLayout } {
  const { brushes, entities, layout } = arenaSource(options);
  const result = new BspCompiler({ fastLighting: true, noVis: true }).compile(brushes, entities);
  return { ...result, layout };
}

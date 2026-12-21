/**
 * Valid player start-point selection for any Quake II BSP map:
 * - `findRandomValidStart(host, opts)` picks a random floor position where the player's
 *   bounding box fits cleanly outside solid geometry, lava, and slime, facing open space.
 * - `findValidStartAtXY(bsp, x, y, opts)` snaps a clicked 2D map coordinate to a valid
 *   floor height using the BSP collision model (so Explorer's map viewer can launch /play
 *   at any clicked spot).
 * - `applyStartPose(host, pose)` places and re-links `host.player` cleanly.
 */
import { collisionModelFromBsp, type BspMap } from '@quake2ts/engine';
import {
  CONTENTS_LAVA,
  CONTENTS_SLIME,
  CONTENTS_SOLID,
  MASK_PLAYERSOLID,
  MASK_SOLID,
  pointContents,
  traceBox,
  type CollisionModel,
  type Vec3,
} from '@quake2ts/shared';
import type { LocalHost } from './localHost.js';
import type { World, WorldEntity } from './world.js';

export const PLAYER_HULL_MINS: Vec3 = { x: -16, y: -16, z: -24 };
export const PLAYER_HULL_MAXS: Vec3 = { x: 16, y: 16, z: 32 };
const LIQUID_HAZARDS = CONTENTS_LAVA | CONTENTS_SLIME;
const HAZARD_CONTENTS = LIQUID_HAZARDS | CONTENTS_SOLID;
const DROP_MASK = MASK_PLAYERSOLID | LIQUID_HAZARDS;

export interface StartPose {
  readonly origin: Vec3;
  readonly yaw: number;
  readonly preserveDeltaAngles?: boolean;
}

/** Returns true if `pose` has finite coordinates and yaw. */
export function isValidStartPose(pose: StartPose): boolean {
  return (
    Number.isFinite(pose.origin.x) &&
    Number.isFinite(pose.origin.y) &&
    Number.isFinite(pose.origin.z) &&
    Number.isFinite(pose.yaw)
  );
}

/** Parses `"x,y,z,yaw"` (or `"x,y,z"` with default yaw 0) into a `StartPose`. */
export function parseStartPose(text: string): StartPose | null {
  const raw = text.split(',').map((s) => s.trim());
  if ((raw.length !== 3 && raw.length !== 4) || raw.some((s) => s === '')) return null;
  const parts = raw.map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return null;
  return {
    origin: { x: parts[0]!, y: parts[1]!, z: parts[2]! },
    yaw: parts.length === 4 ? parts[3]! : 0,
  };
}

/** Formats a `StartPose` as `"x,y,z,yaw"` (rounded to 1 decimal place for clean URLs). */
export function formatStartPose(pose: StartPose): string {
  const r = (n: number) => Math.round(n * 10) / 10;
  return `${r(pose.origin.x)},${r(pose.origin.y)},${r(pose.origin.z)},${r(pose.yaw)}`;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface CollisionProbe {
  trace(start: Vec3, mins: Vec3 | null, maxs: Vec3 | null, end: Vec3, mask: number): {
    fraction: number;
    endpos: Vec3;
    startsolid: boolean;
    allsolid: boolean;
    contents?: number;
    plane?: { normal: Vec3 } | null;
  };
  pointContents(p: Vec3): number;
}

function probeFromWorld(world: World<WorldEntity>, passEnt: WorldEntity | null): CollisionProbe {
  return {
    trace: (start, mins, maxs, end, mask) => world.trace(start, mins, maxs, end, passEnt, mask),
    pointContents: (p) => world.pointContents(p),
  };
}

function probeFromCollisionModel(model: CollisionModel): CollisionProbe {
  const headnode = model.bmodels[0]?.headnode ?? 0;
  return {
    trace: (start, mins, maxs, end, mask) =>
      traceBox({
        model,
        headnode,
        start,
        end,
        mins: mins ?? { x: 0, y: 0, z: 0 },
        maxs: maxs ?? { x: 0, y: 0, z: 0 },
        contentMask: mask,
      }),
    pointContents: (p) => pointContents(p, model, headnode),
  };
}

function validateWithProbe(
  probe: CollisionProbe,
  candidate: Vec3,
  mins: Vec3 = PLAYER_HULL_MINS,
  maxs: Vec3 = PLAYER_HULL_MAXS,
): Vec3 | null {
  // Try dropping from candidate (and slightly lifted if near the floor)
  for (const lift of [0, 16, 32]) {
    const start: Vec3 = { x: candidate.x, y: candidate.y, z: candidate.z + lift };
    const end: Vec3 = { x: candidate.x, y: candidate.y, z: candidate.z + lift - 512 };
    const drop = probe.trace(start, mins, maxs, end, DROP_MASK);
    if (drop.startsolid || drop.allsolid || drop.fraction >= 1) continue;
    if (drop.contents !== undefined && (drop.contents & LIQUID_HAZARDS) !== 0) continue;
    if (drop.plane && drop.plane.normal.z < 0.7) continue;

    const standing: Vec3 = { x: drop.endpos.x, y: drop.endpos.y, z: drop.endpos.z + 1 };
    const check = probe.trace(standing, mins, maxs, standing, DROP_MASK);
    if (check.startsolid || check.allsolid) continue;

    // Reject lava, slime, or solid at surface, hull bottom corners, feet, center, or head
    const bottomZ = standing.z + mins.z;
    const samples: Vec3[] = [
      { x: standing.x, y: standing.y, z: bottomZ - 1 },
      { x: standing.x + mins.x, y: standing.y + mins.y, z: bottomZ },
      { x: standing.x + maxs.x, y: standing.y + mins.y, z: bottomZ },
      { x: standing.x + mins.x, y: standing.y + maxs.y, z: bottomZ },
      { x: standing.x + maxs.x, y: standing.y + maxs.y, z: bottomZ },
      { x: standing.x, y: standing.y, z: bottomZ + 4 },
      standing,
      { x: standing.x, y: standing.y, z: standing.z + maxs.z - 4 },
    ];
    if (samples.some((p) => (probe.pointContents(p) & HAZARD_CONTENTS) !== 0)) {
      continue;
    }

    return standing;
  }
  return null;
}

function pickOpenYawWithProbe(probe: CollisionProbe, origin: Vec3, rand: () => number): number {
  const eye: Vec3 = { x: origin.x, y: origin.y, z: origin.z + 22 };
  const baseOffset = rand() * 45;
  const goodYaws: number[] = [];
  let bestYaw = Math.round(rand() * 360);
  let bestFrac = -1;

  for (let i = 0; i < 8; i++) {
    const yaw = (baseOffset + i * 45) % 360;
    const rad = (yaw * Math.PI) / 180;
    const end: Vec3 = { x: eye.x + Math.cos(rad) * 256, y: eye.y + Math.sin(rad) * 256, z: eye.z };
    const tr = probe.trace(eye, null, null, end, MASK_SOLID);
    if (tr.fraction > bestFrac) {
      bestFrac = tr.fraction;
      bestYaw = yaw;
    }
    if (tr.fraction >= 0.35) {
      goodYaws.push(yaw);
    }
  }

  const chosen = goodYaws.length > 0 ? goodYaws[Math.floor(rand() * goodYaws.length)]! : bestYaw;
  return Math.round(chosen);
}

/** Validates and drops a candidate position to a walkable floor in `world`. */
export function validateStartPosition(
  world: World<WorldEntity>,
  candidate: Vec3,
  passEnt: WorldEntity | null = null,
): Vec3 | null {
  return validateWithProbe(probeFromWorld(world, passEnt), candidate);
}

/** Picks a yaw facing open space from `origin`. */
export function pickOpenYaw(
  world: World<WorldEntity>,
  origin: Vec3,
  rand: () => number = Math.random,
  passEnt: WorldEntity | null = null,
): number {
  return pickOpenYawWithProbe(probeFromWorld(world, passEnt), origin, rand);
}

/**
 * Picks a random valid player start position anywhere on the loaded map in `host`.
 * Samples both spawned entity locations (with random jitter) and non-solid BSP leaf centers,
 * validates player hull clearance + solid floor + no lava/slime, and faces open space.
 */
export function findRandomValidStart(
  host: LocalHost,
  options: { seed?: number; rand?: () => number } = {},
): StartPose {
  const rand = options.rand ?? (options.seed !== undefined ? mulberry32(options.seed) : Math.random);
  const player = host.player;
  const map = host.map;
  const fallback: StartPose = {
    origin: player ? { ...player.origin } : { x: 0, y: 0, z: 0 },
    yaw: player ? player.angles.y : 0,
  };
  if (!map) return fallback;

  const probe = probeFromWorld(map.world, player ?? null);
  const candidates: Vec3[] = [];

  // 1. Collect origins from spawned entities (monsters, items, spawns, path corners, lights)
  map.game.entities.forEachEntity((ent) => {
    if (!ent.inUse || ent === player || ent.index === 0) return;
    const o = ent.origin;
    if (o.x === 0 && o.y === 0 && o.z === 0) return;
    candidates.push({ x: o.x, y: o.y, z: o.z + 8 });
    // Add a jittered nearby point so we don't always land directly on top of an entity
    const angle = rand() * Math.PI * 2;
    const dist = 36 + rand() * 72;
    candidates.push({
      x: o.x + Math.cos(angle) * dist,
      y: o.y + Math.sin(angle) * dist,
      z: o.z + 16,
    });
  });

  // 2. Sample non-solid BSP leaves for broader room/corridor coverage
  const leaves = map.bsp.leafs;
  for (let i = 1; i < leaves.length; i++) {
    const leaf = leaves[i]!;
    if ((leaf.contents & HAZARD_CONTENTS) !== 0) continue;
    const mins = leaf.mins;
    const maxs = leaf.maxs;
    const sx = maxs[0] - mins[0];
    const sy = maxs[1] - mins[1];
    const sz = maxs[2] - mins[2];
    if (sx < 36 || sy < 36 || sz < 60) continue;
    candidates.push({
      x: mins[0] + 18 + rand() * Math.max(1, sx - 36),
      y: mins[1] + 18 + rand() * Math.max(1, sy - 36),
      z: mins[2] + 32 + rand() * Math.max(1, sz - 64),
    });
  }

  // Fisher-Yates shuffle
  for (let i = candidates.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = candidates[i]!;
    candidates[i] = candidates[j]!;
    candidates[j] = tmp;
  }

  const hullMins = player?.mins ?? PLAYER_HULL_MINS;
  const hullMaxs = player?.maxs ?? PLAYER_HULL_MAXS;
  for (const cand of candidates) {
    const valid = validateWithProbe(probe, cand, hullMins, hullMaxs);
    if (valid) {
      return {
        origin: valid,
        yaw: pickOpenYawWithProbe(probe, valid, rand),
      };
    }
  }

  return fallback;
}

/**
 * Given a 2D map coordinate `(x, y)` (e.g. clicked in Explorer's top-down map view), finds a
 * valid standing floor position at that `(x, y)` using the BSP's leaves and collision model.
 */
export function findValidStartAtXY(
  bsp: BspMap,
  x: number,
  y: number,
  options: { preferredZ?: number; rand?: () => number; collisionModel?: CollisionModel } = {},
): StartPose | null {
  const model = options.collisionModel ?? collisionModelFromBsp(bsp);
  const probe = probeFromCollisionModel(model);
  const rand = options.rand ?? Math.random;

  // Gather candidate Z values from all non-solid leaves whose XY box contains (x, y)
  const zSet = new Set<number>();
  if (options.preferredZ !== undefined && Number.isFinite(options.preferredZ)) {
    zSet.add(options.preferredZ);
  }
  for (let i = 1; i < bsp.leafs.length; i++) {
    const leaf = bsp.leafs[i]!;
    if ((leaf.contents & HAZARD_CONTENTS) !== 0) continue;
    if (x < leaf.mins[0] || x > leaf.maxs[0] || y < leaf.mins[1] || y > leaf.maxs[1]) continue;
    zSet.add(leaf.mins[2] + 32);
    zSet.add((leaf.mins[2] + leaf.maxs[2]) * 0.5);
  }
  const zCandidates = [...zSet];

  if (options.preferredZ !== undefined) {
    zCandidates.sort((a, b) => Math.abs(a - options.preferredZ!) - Math.abs(b - options.preferredZ!));
  } else {
    // Prefer higher floors first (most visible in a top-down map)
    zCandidates.sort((a, b) => b - a);
  }

  // Try exact (x, y), then small spiral offsets if clicked right on a wall edge
  const offsets: Array<[number, number]> = [
    [0, 0],
    [16, 0],
    [-16, 0],
    [0, 16],
    [0, -16],
    [24, 24],
    [-24, 24],
    [24, -24],
    [-24, -24],
  ];

  for (const [ox, oy] of offsets) {
    for (const z of zCandidates) {
      const valid = validateWithProbe(probe, { x: x + ox, y: y + oy, z });
      if (valid) {
        return {
          origin: valid,
          yaw: pickOpenYawWithProbe(probe, valid, rand),
        };
      }
    }
  }

  return null;
}

/** Places `host.player` at `pose`, resets velocity, and re-links in the collision world. */
export function applyStartPose(host: LocalHost, pose: StartPose): void {
  const player = host.player;
  if (!player || !isValidStartPose(pose)) return;
  player.origin = { ...pose.origin };
  player.old_origin = { ...pose.origin };
  player.velocity = { x: 0, y: 0, z: 0 };
  player.angles = { x: 0, y: pose.yaw, z: 0 };
  if (player.client) {
    const cmdAngles = player.client.cmd_angles ?? { x: 0, y: 0, z: 0 };
    if (!pose.preserveDeltaAngles) {
      player.client.delta_angles = {
        x: -cmdAngles.x,
        y: pose.yaw - cmdAngles.y,
        z: -cmdAngles.z,
      };
    }
    player.client.v_angle = { x: 0, y: pose.yaw, z: 0 };
    if (player.client.ps) player.client.ps.viewangles = { x: 0, y: pose.yaw, z: 0 };
  }
  host.map?.world.link(player);
}

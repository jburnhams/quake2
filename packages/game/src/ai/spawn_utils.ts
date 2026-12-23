/** The rerelease's monster spawning helpers (rogue/g_rogue_spawn.cpp), used by the carrier and the medic commander. */
import { MASK_MONSTERSOLID, fixStuckObjectGeneric, type Vec3 } from '@quake2ts/shared';
import type { Entity } from '../entities/entity.js';
import type { EntitySystem } from '../entities/system.js';
import { RenderFx } from '@quake2ts/shared';
import { checkBottomFast, checkBottomSlow } from './m_move.js';
import { droptofloorGeneric } from './monsterStart.js';
import { AIFlags } from './constants.js';
import { fadd } from '../fvec.js';

/** CheckSpawnPoint: the box touches nothing. */
export function checkSpawnPoint(origin: Vec3, mins: Vec3, maxs: Vec3, sys: EntitySystem): boolean {
  if (!mins || !maxs) return false;
  const tr = sys.trace(origin, mins, maxs, origin, null, MASK_MONSTERSOLID);
  if (tr.startsolid || tr.allsolid) return false;
  return !tr.ent || tr.ent === sys.world;
}

/** FindSpawnPoint: drop to the floor, unsticking first if need be (fliers only unstick). */
export function findSpawnPoint(startpoint: Vec3, mins: Vec3, maxs: Vec3, sys: EntitySystem, shouldDrop = true): Vec3 | null {
  const drop = (from: Vec3) => droptofloorGeneric(from, mins, maxs, false, null as unknown as Entity, MASK_MONSTERSOLID, false, sys);
  const dropped = shouldDrop ? drop(startpoint) : null;
  if (dropped) return dropped;

  const fix = fixStuckObjectGeneric({
    origin: { ...startpoint },
    mins,
    maxs,
    trace: (start, tmins, tmaxs, end) => {
      const tr = sys.trace(start, tmins, tmaxs, end, null, MASK_MONSTERSOLID);
      return { fraction: tr.fraction, endpos: tr.endpos, allsolid: tr.allsolid, startsolid: tr.startsolid, planeNormal: tr.plane?.normal };
    },
  });
  if (fix.result === 'no-good-position') return null;
  // fixed, so drop again
  return shouldDrop ? drop(fix.origin) : { ...fix.origin };
}

/** CheckGroundSpawnPoint: room for the box, and ground under it. (The C takes a height it does not use.) */
export function checkGroundSpawnPoint(origin: Vec3, mins: Vec3, maxs: Vec3, _height: number, _gravity: number, sys: EntitySystem): boolean {
  if (!checkSpawnPoint(origin, mins, maxs, sys)) return false;
  if (checkBottomFast(fadd(origin, mins), fadd(origin, maxs), false, sys)) return true;
  return checkBottomSlow(origin, mins, maxs, null as unknown as Entity, MASK_MONSTERSOLID, false, false, sys);
}

/** CreateMonster: a monster of `classname` put into the world by another. */
export function createMonster(origin: Vec3, angles: Vec3, classname: string, sys: EntitySystem): Entity | null {
  const spawn = sys.getSpawnFunction(classname);
  const ent = sys.spawn();
  ent.origin = { ...origin };
  ent.angles = { ...angles };
  ent.classname = classname;
  ent.monsterinfo.aiflags |= AIFlags.DoNotCount;
  ent.gravityVector = { x: 0, y: 0, z: -1 };
  if (!spawn) {
    sys.freeImmediate(ent);
    return null;
  }
  spawn(ent, {
    keyValues: { classname },
    entities: sys,
    health_multiplier: 1,
    warn: () => {},
    free: (e) => sys.freeImmediate(e),
  });
  ent.renderfx |= RenderFx.IrVisible;
  return ent;
}

/** CreateFlyMonster: fliers only need the volume to be clear. */
export function createFlyMonster(origin: Vec3, angles: Vec3, mins: Vec3, maxs: Vec3, classname: string, sys: EntitySystem): Entity | null {
  if (!checkSpawnPoint(origin, mins, maxs, sys)) return null;
  return createMonster(origin, angles, classname, sys);
}

/** CreateGroundMonster: a monster of `classname` at a checked spot. */
export function createGroundMonster(
  origin: Vec3, angles: Vec3, mins: Vec3, maxs: Vec3, classname: string, height: number, sys: EntitySystem,
): Entity | null {
  if (!checkGroundSpawnPoint(origin, mins, maxs, height, -1, sys)) return null;
  return createMonster(origin, angles, classname, sys);
}
